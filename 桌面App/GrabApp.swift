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

@MainActor
final class Model: ObservableObject {
    @Published var status: Status?
    @Published var tickets: [Ticket] = []
    @Published var busy = false
    @Published var banner: String?
    @Published var lastRefresh: Date?
    @Published var actionNote: String = ""

    private let key = NSHomeDirectory() + "/Desktop/开发者指令/抢单助手/.keys/grab_launcher"
    private let host = "ubuntu@165.154.182.164"

    func refresh() { call("status") }
    func start() { call("start") }
    func stop() { call("stop") }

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

struct ContentView: View {
    @EnvironmentObject var model: Model
    @State private var filter = "all"
    @State private var autoRefresh = true
    private let timer = Timer.publish(every: 20, on: .main, in: .common).autoconnect()

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            header
            if let note = model.banner { banner(note) }
            metrics
            ticketSection
            footer
        }
        .padding(20)
        .frame(minWidth: 960, idealWidth: 1040, minHeight: 620, idealHeight: 740)
        .background(Color(nsColor: .windowBackgroundColor))
        .onAppear { model.refresh() }
        .onReceive(timer) { _ in if autoRefresh { model.refresh() } }
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 14) {
            Circle()
                .fill((model.status?.running ?? false) ? Color.green : Color.secondary.opacity(0.4))
                .frame(width: 12, height: 12)
            VStack(alignment: .leading, spacing: 2) {
                Text("抢单助手").font(.system(size: 26, weight: .semibold))
                Text(model.status == nil ? "正在连接服务器…"
                     : ((model.status?.running ?? false) ? "运行中 · 洛杉矶 165.154.182.164" : "已停止"))
                    .font(.system(size: 12)).foregroundStyle(.secondary)
            }
            Spacer()
            if model.busy { ProgressView().controlSize(.small) }
            Button("启动") { model.start() }
                .buttonStyle(.borderedProminent)
                .tint(.green)
                .disabled(model.busy)
            Button("停止") { model.stop() }
                .buttonStyle(.bordered)
                .tint(.red)
                .disabled(model.busy)
            Button("刷新") { model.refresh() }
                .buttonStyle(.bordered)
                .disabled(model.busy)
        }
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
        return HStack(spacing: 12) {
            metric("监控", (s?.monitorAlive ?? false) ? "在线" : "离线",
                   (s?.monitorAlive ?? false) ? .green : .red)
            metric("轮询", "\(s?.intervalMs ?? 0) ms", .primary)
            metric("错误", "\(s?.errors ?? 0)", (s?.errors ?? 0) == 0 ? .primary : .orange)
            metric("构建", (s?.buildOk ?? false) ? "一致" : "不一致",
                   (s?.buildOk ?? false) ? .green : .red)
            metric("令牌", "\(s?.tokens ?? 0)", (s?.tokens ?? 0) >= 10 ? .primary : .orange)
            metric("队列", "核对 \(s?.check ?? 0) · 待审 \(s?.review ?? 0)", .primary)
        }
    }

    private func metric(_ title: String, _ value: String, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.system(size: 11)).foregroundStyle(.secondary)
            Text(value).font(.system(size: 16, weight: .medium)).foregroundStyle(color)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 10))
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
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("延迟分析").font(.system(size: 15, weight: .semibold))
                Text("抢到 \(winStats.count) 单 · 中位 \(msString(winStats.median)) · 最快 \(msString(winStats.best))")
                    .font(.system(size: 11)).foregroundStyle(.secondary)
                Spacer()
                Picker("", selection: $filter) {
                    Text("全部").tag("all")
                    Text("抢到的").tag("win")
                    Text("丢失的").tag("lost")
                }
                .pickerStyle(.segmented)
                .frame(width: 240)
            }
            Text("抢到 = 入队 → 我们拿到　·　丢失 = 入队 → 我们多久后发现被接手（不是对方速度）　·　审核类单的入队时刻≈对方接单瞬间")
                .font(.system(size: 10)).foregroundStyle(.tertiary)
            headerRow
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(Array(filtered.enumerated()), id: \.element.no) { idx, t in
                        row(t)
                        if idx < filtered.count - 1 {
                            Rectangle().fill(Color.primary.opacity(0.06)).frame(height: 1)
                        }
                    }
                    if filtered.isEmpty {
                        Text("还没有记录").font(.system(size: 12))
                            .foregroundStyle(.secondary).padding(.vertical, 30)
                    }
                }
            }
            .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 10))
            .frame(height: 380)
        }
    }

    private var headerRow: some View {
        HStack(spacing: 8) {
            Text("工单号").frame(width: 150, alignment: .leading)
            Text("结果").frame(width: 86, alignment: .leading)
            Text("入队时刻").frame(width: 110, alignment: .trailing)
            Text("到手/丢失").frame(width: 110, alignment: .trailing)
            Text("耗时 / 发现").frame(width: 100, alignment: .trailing)
            Text("对手").frame(width: 92, alignment: .leading)
            Spacer()
        }
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(.secondary)
        .padding(.horizontal, 12)
    }

    private func row(_ t: Ticket) -> some View {
        HStack(spacing: 8) {
            Text(t.no).font(.system(size: 12, design: .monospaced)).frame(width: 150, alignment: .leading)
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
            Spacer()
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
