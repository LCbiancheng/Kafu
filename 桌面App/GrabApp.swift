import SwiftUI
import Foundation

// MARK: - 数据模型

struct Payload: Decodable {
    let ok: Bool
    let serverEpochMs: Double?
    let status: Status
    let tickets: [Ticket]
}

struct Status: Decodable {
    let chrome: String?
    let watchdog: String?
    let boot: String?
    let monitorAlive: Bool?
    let intervalMs: Int?
    let mode: String?
    let fetches: Int?
    let errors: Int?
    let lastError: String?
    let warmAgeMs: Double?
    let buildOk: Bool?
    let buildMismatch: [String]?
    let check: Int?
    let review: Int?
    let tokens: Int?
    let pool: Int?
    let guardMode: String?

    enum CodingKeys: String, CodingKey {
        case chrome, watchdog, boot, monitorAlive, intervalMs, mode, fetches, errors, lastError
        case warmAgeMs, buildOk, buildMismatch, check, review, tokens, pool
        case guardMode = "guard"
    }

    var running: Bool { chrome == "active" }
}

struct Ticket: Decodable, Identifiable {
    let no: String
    let createdAt: Double?
    let queuedAt: Double?
    let result: String
    let markAt: Double?
    let latencyMs: Double?
    let competitor: String?
    let shot: Int?
    let sinceMs: Int?
    let reason: String?
    let id: String?
    let stale: Bool?
    var stormShots: Int?
    var stormStopReason: String?

    var key: String { no }
    var idValue: String { no }

    var resultLabel: String {
        switch result {
        case "win": return "抢到"
        case "lost": return "丢失"
        case "skip": return "按规则放弃"
        default: return "观察中"
        }
    }
}

// MARK: - 网络（走 ssh 调服务器上的 Python）

struct ShellError: Error, LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

struct WinNotice {
    let latest: Ticket
    let count: Int
}

@MainActor
final class Model: ObservableObject {
    @Published var status: Status?
    @Published var tickets: [Ticket] = []
    @Published var busy = false
    @Published var banner: String?
    @Published var lastRefresh: Date?
    @Published var actionNote: String = ""
    @Published private(set) var winNotice: WinNotice?

    private var seenWins = Set<String>()
    private var hasWinBaseline = false
    private var firstSnapshotTime: Double?

    private let key = NSHomeDirectory() + "/Desktop/开发者指令/抢单助手/.keys/grab_launcher"
    private let host = "ubuntu@165.154.182.164"

    func refresh() { call("status") }
    func start() { call("start") }
    func stop() { call("stop") }
    func dismissWinNotice() { winNotice = nil }

    private func observeWins(in payload: Payload) {
        // 后端暂时读不到页面时也可能返回空列表，等首份有效快照再建立基线。
        guard payload.ok, payload.status.monitorAlive == true || !payload.tickets.isEmpty else { return }
        let wins = payload.tickets.filter { $0.result == "win" }
        guard hasWinBaseline else {
            seenWins.formUnion(wins.map(\.no))
            firstSnapshotTime = payload.serverEpochMs
            hasWinBaseline = true
            return
        }

        let fresh = wins.filter { ticket in
            guard seenWins.insert(ticket.no).inserted else { return false }
            if let firstSnapshotTime, let at = ticket.markAt { return at >= firstSnapshotTime }
            return true
        }
        guard var latest = fresh.max(by: { ($0.markAt ?? 0) < ($1.markAt ?? 0) }) else { return }
        if let previous = winNotice?.latest, (previous.markAt ?? 0) > (latest.markAt ?? 0) {
            latest = previous
        }
        winNotice = WinNotice(latest: latest, count: (winNotice?.count ?? 0) + fresh.count)
    }

    private func call(_ action: String) {
        guard !busy else { return }
        busy = true
        banner = nil
        let remote = "python3 /home/ubuntu/grab/app_backend.py \(action)"
        let args = ["-i", key, "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=15",
                    "-o", "ServerAliveInterval=5", host, remote]
        Task.detached(priority: .userInitiated) {
            let result = Self.shell("/usr/bin/ssh", args)
            await MainActor.run {
                self.busy = false
                self.lastRefresh = Date()
                switch result {
                case .success(let text):
                    self.apply(text, action: action)
                case .failure(let err):
                    self.banner = "连不上服务器：\(err.localizedDescription)"
                }
            }
        }
    }

    private func apply(_ text: String, action: String) {
        guard let start = text.firstIndex(of: "{"),
              let data = String(text[start...]).data(using: .utf8) else {
            banner = "返回内容无法解析"
            return
        }
        do {
            let payload = try JSONDecoder().decode(Payload.self, from: data)
            status = payload.status
            tickets = payload.tickets.sorted { ($0.queuedAt ?? 0) > ($1.queuedAt ?? 0) }
            observeWins(in: payload)
            switch action {
            case "start": actionNote = "已发送启动命令"
            case "stop": actionNote = "已停止抢单"
            default: actionNote = ""
            }
        } catch {
            banner = "解析失败：\(error.localizedDescription)"
        }
    }

    nonisolated private static func shell(_ path: String, _ args: [String]) -> Result<String, ShellError> {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: path)
        proc.arguments = args
        let out = Pipe(), err = Pipe()
        proc.standardOutput = out
        proc.standardError = err
        do { try proc.run() } catch { return .failure(ShellError(message: error.localizedDescription)) }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        proc.waitUntilExit()
        let text = String(data: data, encoding: .utf8) ?? ""
        let errText = String(data: err.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        try? ("\(Date()) args=\(args.joined(separator: " "))\nstatus=\(proc.terminationStatus)\n--- stdout ---\n\(text)\n--- stderr ---\n\(errText)\n")
            .write(toFile: "/tmp/grabapp.log", atomically: true, encoding: .utf8)
        if proc.terminationStatus != 0 || text.isEmpty {
            return .failure(ShellError(message: errText.isEmpty ? "ssh 退出码 \(proc.terminationStatus)" : errText))
        }
        return .success(text)
    }
}

// MARK: - 格式化

private let clock: DateFormatter = {
    let f = DateFormatter()
    f.dateFormat = "HH:mm:ss.SSS"
    return f
}()

func msString(_ ms: Double?) -> String {
    guard let ms, ms.isFinite else { return "—" }
    return String(format: "%.0f ms", ms)
}

func timeString(_ epochMs: Double?) -> String {
    guard let epochMs, epochMs > 0 else { return "—" }
    return clock.string(from: Date(timeIntervalSince1970: epochMs / 1000))
}

// MARK: - 界面

struct WinNoticeView: View {
    let notice: WinNotice
    let dismiss: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 25, weight: .semibold))
                .foregroundStyle(.green)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(notice.count == 1 ? "抢到新单" : "已抢到 \(notice.count) 单")
                    .font(.headline)
                Text(notice.latest.no)
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
            Button(action: dismiss) {
                Image(systemName: "xmark.circle.fill")
                    .symbolRenderingMode(.hierarchical)
                    .font(.system(size: 17))
                    .foregroundStyle(.secondary)
                    .frame(width: 28, height: 28)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("关闭抢单提示")
            .help("关闭抢单提示")
        }
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .padding(.vertical, 9)
        .background {
            TimelineView(.animation(minimumInterval: 1.0 / 24, paused: reduceMotion)) { frame in
                let phase = reduceMotion ? 0 : frame.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 4) / 4
                let pulse = reduceMotion ? 0.8 : 0.78 + 0.22 * cos(phase * 2 * .pi)
                let rainbow = LinearGradient(colors: [.pink, .orange, .yellow, .green, .cyan, .blue, .purple, .pink],
                                             startPoint: .leading, endPoint: .trailing)
                ZStack {
                    Capsule().fill(rainbow).opacity(scheme == .dark ? 0.20 : 0.12)
                    Capsule().strokeBorder(rainbow, lineWidth: 2)
                        .shadow(color: .pink.opacity(scheme == .dark ? 0.45 : 0.22), radius: 4)
                }
                .hueRotation(.degrees(360 * phase))
                .opacity(pulse)
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
        .background(.regularMaterial, in: Capsule())
    }
}

struct ContentView: View {
    @EnvironmentObject var model: Model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var filter = "all"
    @State private var autoRefresh = true
    private let timer = Timer.publish(every: 20, on: .main, in: .common).autoconnect()

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            header
            if let note = model.banner { banner(note) }
            metrics
            ticketSection
            footer
        }
        .padding(.horizontal, 24)
        .padding(.top, 16)
        .padding(.bottom, 12)
        .frame(minWidth: 900, idealWidth: 1040, minHeight: 550, idealHeight: 700)
        .background(Color(nsColor: .windowBackgroundColor))
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button(action: model.start) { Label("启动", systemImage: "play.fill") }
                    .disabled(model.busy)
                    .help("启动抢单")
                Button(action: model.stop) { Label("停止", systemImage: "stop.fill") }
                    .disabled(model.busy)
                    .help("停止抢单")
                Button(action: model.refresh) { Label("刷新", systemImage: "arrow.clockwise") }
                    .disabled(model.busy)
                    .keyboardShortcut("r", modifiers: .command)
                    .help("刷新工单（⌘R）")
            }
        }
        .onAppear { model.refresh() }
        .onReceive(timer) { _ in if autoRefresh { model.refresh() } }
    }

    private var header: some View {
        HStack(spacing: 12) {
            Image(systemName: "square.3.layers.3d")
                .font(.system(size: 24, weight: .medium))
                .foregroundStyle(.blue)
                .frame(width: 44, height: 44)
                .background(.blue.opacity(0.11), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            VStack(alignment: .leading, spacing: 4) {
                Text("队列概览").font(.system(size: 24, weight: .semibold))
                HStack(spacing: 6) {
                    Circle()
                        .fill(model.status?.running == true ? Color.green : .secondary)
                        .frame(width: 7, height: 7)
                    Text(model.status == nil ? "等待连接" : (model.status?.running == true ? "运行中" : "已停止"))
                    Text("·  洛杉矶")
                        .help("服务器 165.154.182.164")
                    if model.busy { ProgressView().controlSize(.mini) }
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
            }
            Spacer()
            if let notice = model.winNotice {
                WinNoticeView(notice: notice, dismiss: model.dismissWinNotice)
                    .transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
        .frame(minHeight: 58)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.22), value: model.winNotice != nil)
    }

    private func banner(_ text: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
            Text(text).font(.system(size: 12))
            Spacer()
        }
        .padding(10)
        .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
    }

    private var metrics: some View {
        let s = model.status
        return HStack(spacing: 0) {
            metric("监控", "waveform.path.ecg", s?.monitorAlive.map { $0 ? "在线" : "离线" } ?? "—",
                   s?.monitorAlive == true ? .green : .secondary)
            Divider()
            metric("轮询", "timer", s?.intervalMs.map { "\($0) ms" } ?? "—")
            Divider()
            metric("错误", "exclamationmark.circle", s?.errors.map(String.init) ?? "—",
                   (s?.errors ?? 0) > 0 ? .orange : .primary)
            Divider()
            metric("构建", "shippingbox", s?.buildOk.map { $0 ? "一致" : "不一致" } ?? "—",
                   s?.buildOk == false ? .orange : .primary)
            Divider()
            metric("令牌", "circle.hexagongrid", s?.tokens.map(String.init) ?? "—",
                   s?.tokens.map { $0 < 10 } == true ? .orange : .primary)
            Divider()
            metric("队列", "tray.2", "核对 \(s?.check.map(String.init) ?? "—") · 待审 \(s?.review.map(String.init) ?? "—")")
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 15)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(.quaternary) }
    }

    private func metric(_ title: String, _ symbol: String, _ value: String, _ color: Color = .primary) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Label(title, systemImage: symbol).font(.caption).foregroundStyle(.secondary)
            Text(value)
                .font(.system(size: 15, weight: .semibold)).monospacedDigit()
                .foregroundStyle(color).lineLimit(1).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 14)
    }

    private var winStats: (count: Int, median: Double?, best: Double?) {
        let wins = model.tickets.filter { $0.result == "win" }.compactMap { $0.latencyMs }.sorted()
        guard !wins.isEmpty else { return (0, nil, nil) }
        return (wins.count, wins[wins.count / 2], wins.first)
    }

    private var filtered: [Ticket] {
        switch filter {
        case "win": return model.tickets.filter { $0.result == "win" }
        case "lost": return model.tickets.filter { $0.result == "lost" }
        default: return model.tickets
        }
    }

    private var ticketSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text("工单记录").font(.title3.weight(.semibold))
                    Text("抢到 \(winStats.count) 单 · 中位 \(msString(winStats.median)) · 最快 \(msString(winStats.best))")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Picker("", selection: $filter) {
                    Text("全部").tag("all")
                    Text("抢到的").tag("win")
                    Text("丢失的").tag("lost")
                }
                .pickerStyle(.segmented)
                .frame(width: 210)
            }
            .padding(16)
            Divider()
            headerRow
                .padding(.vertical, 8)
                .background(.quaternary.opacity(0.5))
            Divider()
            if filtered.isEmpty {
                VStack(spacing: 9) {
                    Image(systemName: "tray").font(.system(size: 28, weight: .light))
                    Text(filter == "all" ? "暂无工单记录" : (filter == "win" ? "暂无抢到的工单" : "暂无丢失的工单"))
                        .font(.callout)
                }
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(Array(filtered.enumerated()), id: \.element.no) { idx, t in
                            row(t)
                            if idx < filtered.count - 1 {
                                Divider().padding(.horizontal, 14)
                            }
                        }
                    }
                }
            }
            Divider()
            Text("抢到耗时从入队算到确认接手，丢失耗时算到发现工单已被接手。审核类工单的入队时刻通常接近审核接手时刻。")
                .font(.caption).foregroundStyle(.secondary)
                .padding(.horizontal, 14).padding(.vertical, 9)
        }
        .background(Color(nsColor: .controlBackgroundColor))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(.quaternary) }
    }

    private var headerRow: some View {
        HStack(spacing: 8) {
            Text("工单号").frame(maxWidth: .infinity, alignment: .leading)
            Text("结果").frame(width: 86, alignment: .leading)
            Text("入队时刻").frame(width: 110, alignment: .trailing)
            Text("到手/丢失").frame(width: 110, alignment: .trailing)
            Text("耗时 / 发现").frame(width: 100, alignment: .trailing)
            Text("对手").frame(width: 92, alignment: .leading)
        }
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(.secondary)
        .padding(.horizontal, 12)
    }

    private func row(_ t: Ticket) -> some View {
        HStack(spacing: 8) {
            Text(t.no).font(.system(size: 12, design: .monospaced)).frame(maxWidth: .infinity, alignment: .leading)
            badge(t)
            Text(timeString(t.queuedAt)).font(.system(size: 12, design: .monospaced))
                .frame(width: 110, alignment: .trailing)
            Text(timeString(t.markAt)).font(.system(size: 12, design: .monospaced))
                .frame(width: 110, alignment: .trailing)
            Text(latencyText(t))
                .font(.system(size: 12, weight: .medium, design: .monospaced))
                .foregroundStyle(t.result == "win" ? .green : (t.result == "lost" ? .red : .secondary))
                .frame(width: 100, alignment: .trailing)
            Text(t.competitor?.isEmpty == false ? t.competitor! : "—")
                .font(.system(size: 12)).foregroundStyle(.secondary)
                .frame(width: 92, alignment: .leading)
        }
        .frame(height: 38)
        .padding(.horizontal, 12)
        .contentShape(Rectangle())
    }

    private func latencyText(_ t: Ticket) -> String {
        // 丢失单量的是「我们多久之后发现已被接手」；审核类单的入队时刻本身就是对方接单的瞬间，
        // 所以这里绝对不能当成对方的速度来读。
        if let ms = t.latencyMs {
            return t.result == "lost" ? "发现 +" + msString(ms) : msString(ms)
        }
        if t.stale == true { return "晚发现" }
        return "—"
    }

    private func badge(_ t: Ticket) -> some View {
        let color: Color = t.result == "win" ? .green : (t.result == "lost" ? .red : .secondary)
        return Text(t.resultLabel)
            .font(.system(size: 11, weight: .medium))
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(color.opacity(0.14), in: Capsule())
            .foregroundStyle(color)
            .frame(width: 86, alignment: .leading)
    }

    private var footer: some View {
        HStack(spacing: 12) {
            Toggle("每 20 秒自动刷新", isOn: $autoRefresh).toggleStyle(.switch).controlSize(.mini)
            if let t = model.lastRefresh {
                Text("上次刷新 \(clock.string(from: t))").font(.system(size: 11)).foregroundStyle(.secondary)
            }
            if !model.actionNote.isEmpty {
                Text(model.actionNote).font(.system(size: 11)).foregroundStyle(.secondary)
            }
            Spacer()
            Text("令牌 \(model.status?.tokens ?? 0) · 预解 \(model.status?.pool ?? 0)")
                .font(.system(size: 11)).foregroundStyle(.secondary)
                .fixedSize()
        }
    }
}

@main
struct GrabApp: App {
    @StateObject private var model = Model()
    var body: some Scene {
        WindowGroup("抢单助手") {
            ContentView().environmentObject(model)
        }
        .defaultSize(width: 1040, height: 760)
        .commands { CommandGroup(replacing: .newItem) {} }
    }
}
