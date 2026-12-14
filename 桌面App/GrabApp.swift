import SwiftUI
import Foundation
import QuartzCore

// MARK: - 数据模型

struct Payload: Decodable {
    let ok: Bool
    let serverEpochMs: Double?
    let status: Status
    var tickets: [Ticket]
}

struct Status: Decodable, Equatable {
    let chrome: String?
    let monitorAlive: Bool?
    let intervalMs: Int?
    let errors: Int?
    let buildOk: Bool?
    let check: Int?
    let review: Int?
    let tokens: Int?
    let pool: Int?

    var running: Bool { chrome == "active" }
}

struct Ticket: Decodable, Identifiable, Equatable {
    let no: String
    let queuedAt: Double?
    let result: String
    let markAt: Double?
    let latencyMs: Double?
    let competitor: String?
    let stale: Bool?
    var id: String { no }

    var resultLabel: String {
        switch result {
        case "win": return "抢到"
        case "lost": return "丢失"
        case "skip": return "按规则放弃"
        default: return "观察中"
        }
    }
}

enum TicketFilter: String, CaseIterable, Identifiable {
    case all = "全部工单"
    case won = "已抢到"
    case lost = "已丢失"

    var id: Self { self }

    var symbol: String {
        switch self {
        case .all: return "tray.full"
        case .won: return "checkmark.circle"
        case .lost: return "xmark.circle"
        }
    }
}

struct TicketHistory: Equatable {
    let all: [Ticket]
    let won: [Ticket]
    let lost: [Ticket]
    let median: Double?
    let best: Double?

    init(_ tickets: [Ticket] = []) {
        all = tickets
        won = all.filter { $0.result == "win" }
        lost = all.filter { $0.result == "lost" }
        let times = won.compactMap(\.latencyMs).sorted()
        best = times.first
        median = times.isEmpty ? nil : (times[(times.count - 1) / 2] + times[times.count / 2]) / 2
    }

    func rows(for filter: TicketFilter) -> [Ticket] {
        switch filter {
        case .all: return all
        case .won: return won
        case .lost: return lost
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
    @Published private(set) var history = TicketHistory()
    @Published var busy = false
    @Published var banner: String?
    @Published var lastRefresh: Date?
    @Published var actionNote: String = ""
    @Published private(set) var winNotice: WinNotice?

    private var seenWins = Set<String>()
    private var hasWinBaseline = false
    private var firstSnapshotTime: Double?
    private var lastRequestAt: ContinuousClock.Instant?

    private let host = "ubuntu@152.32.233.173"

    func refresh() { call("status") }
    func start() { call("start") }
    func stop() { call("stop") }
    func dismissWinNotice() { winNotice = nil }

    // 窗口恢复时按上一次请求的时间补刷。关闭自动刷新或窗口不可见时取消等待。
    func refreshWhileVisible() async {
        while !Task.isCancelled {
            var due = lastRequestAt?.advanced(by: .seconds(20)) ?? .now
            if due <= .now {
                refresh()
                due = .now.advanced(by: .seconds(20))
            }
            do { try await Task.sleep(until: due, tolerance: .seconds(1), clock: .continuous) }
            catch { return }
        }
    }

    private func observeWins(in payload: Payload) {
        // 后端暂时读不到页面时也可能返回空列表，等首份有效快照再建立基线。
        guard payload.ok, payload.status.monitorAlive == true || !payload.tickets.isEmpty else { return }
        let wins = history.won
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
        lastRequestAt = .now
        busy = true
        let remote = "python3 /home/ubuntu/grab/app_backend.py \(action)"
        let args = ["-p", "liu03260597", "ssh", "-o", "StrictHostKeyChecking=no",
                    "-o", "UserKnownHostsFile=/dev/null", "-o", "ConnectTimeout=15",
                    "-o", "ServerAliveInterval=5",
                    "-o", "ControlMaster=auto", "-o", "ControlPath=/tmp/grab-ssh-%r@%h:%p",
                    "-o", "ControlPersist=300", host, remote]
        Task.detached(priority: .userInitiated) {
            var attempt = Self.shell("/opt/homebrew/bin/sshpass", args)
            // 建主连接偶发被掐（网络丢包/防爆破），失败就重试，最多 3 次；
            // 主连接一旦建立，后续 300 秒内都复用同一条，不再重复握手。
            for _ in 0..<2 {
                if case .success = attempt { break }
                try? await Task.sleep(nanoseconds: 1_200_000_000)
                attempt = Self.shell("/opt/homebrew/bin/sshpass", args)
            }
            let result = attempt
            await MainActor.run {
                self.busy = false
                switch result {
                case .success(let payload):
                    self.apply(payload, action: action)
                case .failure(let err):
                    if !self.actionNote.isEmpty { self.actionNote = "" }
                    if self.banner != err.message { self.banner = err.message }
                }
            }
        }
    }

    private func apply(_ payload: Payload, action: String) {
        if banner != nil { banner = nil }
        if status != payload.status { status = payload.status }
        let changed = history.all != payload.tickets
        if changed {
            history = TicketHistory(payload.tickets)
        }
        if changed || !hasWinBaseline {
            observeWins(in: payload)
        }
        lastRefresh = Date()
        switch action {
        case "start": actionNote = "已发送启动命令"
        case "stop": actionNote = "已停止抢单"
        default:
            if !actionNote.isEmpty { actionNote = "" }
        }
    }

    nonisolated private static func shell(_ path: String, _ args: [String]) -> Result<Payload, ShellError> {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: path)
        proc.arguments = args
        let out = Pipe(), err = Pipe()
        proc.standardOutput = out
        proc.standardError = err
        do { try proc.run() } catch { return .failure(ShellError(message: error.localizedDescription)) }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        proc.waitUntilExit()
        if proc.terminationStatus != 0 || data.isEmpty {
            let detail = String(decoding: err.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let reason = detail.isEmpty ? "ssh 退出码 \(proc.terminationStatus)" : detail
            return .failure(ShellError(message: "连不上服务器：\(reason)"))
        }
        return decodeSnapshot(data)
    }

    nonisolated static func decodeSnapshot(_ data: Data) -> Result<Payload, ShellError> {
        guard let start = data.firstIndex(of: UInt8(ascii: "{")) else {
            return .failure(ShellError(message: "返回内容无法解析"))
        }
        do {
            var payload = try JSONDecoder().decode(Payload.self, from: data[start...])
            guard payload.ok else { return .failure(ShellError(message: "未能读取工单状态")) }
            // 服务器通常已按入队时间倒序返回，兼容旧版乱序记录。
            if zip(payload.tickets, payload.tickets.dropFirst()).contains(where: {
                ($0.queuedAt ?? 0) < ($1.queuedAt ?? 0)
            }) {
                payload.tickets.sort { ($0.queuedAt ?? 0) > ($1.queuedAt ?? 0) }
            }
            return .success(payload)
        } catch {
            return .failure(ShellError(message: "解析失败：\(error.localizedDescription)"))
        }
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

// MARK: - 新单提醒

// 图层只在出现新单时创建。颜色和亮度由 Core Animation 插值，SwiftUI 不再逐帧构造视图。
struct RainbowEdge: NSViewRepresentable {
    let animating: Bool

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        let gradient = CAGradientLayer()
        gradient.startPoint = CGPoint(x: 0, y: 0.5)
        gradient.endPoint = CGPoint(x: 1, y: 0.5)
        gradient.cornerRadius = 25
        gradient.colors = Self.colors.map(\.cgColor)
        view.layer = gradient
        view.wantsLayer = true
        return view
    }

    private static let colors: [NSColor] = [
        .systemPink, .systemOrange, .systemYellow, .systemGreen,
        .systemTeal, .systemBlue, .systemIndigo, .systemPurple
    ]

    func updateNSView(_ view: NSView, context: Context) {
        guard let layer = view.layer else { return }
        if !animating {
            layer.removeAnimation(forKey: "rainbow")
            return
        }
        guard layer.animation(forKey: "rainbow") == nil else { return }
        let cycle = CAKeyframeAnimation(keyPath: "colors")
        let palette = Self.colors
        cycle.values = (0...palette.count).map { step in
            palette.indices.map { i in
                let color = palette[(i + step) % palette.count]
                return color.withAlphaComponent(step.isMultiple(of: 2) ? 1 : 0.45).cgColor
            }
        }
        cycle.duration = 9.6
        cycle.repeatCount = .infinity
        cycle.preferredFrameRateRange = CAFrameRateRange(minimum: 8, maximum: 15, preferred: 12)
        layer.add(cycle, forKey: "rainbow")
    }
}

struct WinNoticeView: View {
    let notice: WinNotice
    let visible: Bool
    let dismiss: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 23, weight: .medium))
                .foregroundStyle(.green)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(notice.count == 1 ? "抢到新单" : "已抢到 \(notice.count) 单")
                    .font(.headline)
                Text(notice.latest.no)
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .help(notice.latest.no)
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
        .padding(.leading, 14)
        .padding(.trailing, 7)
        .frame(height: 46)
        .background(Color(nsColor: .controlBackgroundColor), in: Capsule())
        .padding(2)
        .background {
            RainbowEdge(animating: visible && !reduceMotion)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }
}

// MARK: - 侧栏

struct Sidebar: View {
    let status: Status?
    let refreshFailed: Bool
    let history: TicketHistory
    @Binding var filter: TicketFilter
    @Binding var autoRefresh: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            serviceState
                .padding(.horizontal, 9)
                .padding(.bottom, 22)
            sectionTitle("工单记录")
            ForEach(TicketFilter.allCases) { item in
                filterButton(item)
            }
            sectionTitle("队列数量").padding(.top, 20)
            value("需核对", status?.check)
            value("待审核", status?.review)
            sectionTitle("运行状态").padding(.top, 20)
            value("轮询间隔", status?.intervalMs, suffix: " ms")
            value("查询错误", status?.errors, warning: (status?.errors ?? 0) > 0)
            value("令牌", status?.tokens, warning: status?.tokens.map { $0 < 10 } == true)
            value("预解", status?.pool)
            HStack {
                Text("构建")
                Spacer()
                Text(status?.buildOk.map { $0 ? "一致" : "不一致" } ?? "—")
                    .foregroundStyle(status?.buildOk == false ? Color.orange : .secondary)
            }
            .frame(height: 27)
            .padding(.horizontal, 10)
            Spacer(minLength: 16)
            Divider()
            Toggle(isOn: $autoRefresh) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("自动刷新")
                    Text("窗口可见时每 20 秒").font(.caption).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .toggleStyle(.switch)
            .controlSize(.small)
            .padding(.horizontal, 8)
            .padding(.top, 14)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 18)
        .frame(width: 206)
        .background(Color(nsColor: .windowBackgroundColor))
    }

    private var serviceState: some View {
        let running = status?.running == true
        let online = status?.monitorAlive == true
        let title: String
        let detail: String
        let color: Color
        if refreshFailed {
            title = "刷新失败"
            detail = status == nil ? "暂无数据" : "显示上次数据"
            color = .orange
        } else if status == nil {
            title = "等待连接"
            detail = "2 核 · 2 GB"
            color = .secondary
        } else {
            title = running ? "运行中" : "已停止"
            detail = online ? "监控在线" : "监控离线"
            color = running ? (online ? .green : .orange) : .secondary
        }
        return HStack(spacing: 10) {
            Image(systemName: refreshFailed ? "exclamationmark.triangle" : "waveform.path.ecg")
                .font(.system(size: 19, weight: .semibold))
                .foregroundStyle(color)
                .frame(width: 37, height: 37)
                .background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.system(size: 15, weight: .semibold))
                Text(detail).font(.caption).foregroundStyle(.secondary)
            }
        }
        .help("服务器 152.32.233.173 · 2 核 · 2 GB")
    }

    private func filterButton(_ item: TicketFilter) -> some View {
        let selected = item == filter
        return Button {
            filter = item
        } label: {
            HStack(spacing: 8) {
                Image(systemName: item.symbol)
                    .frame(width: 18)
                    .foregroundStyle(selected ? Color.white : .accentColor)
                Text(item.rawValue)
                Spacer()
                Text(status == nil ? "—" : history.rows(for: item).count.formatted())
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(selected ? Color.white : .secondary)
            }
            .foregroundStyle(selected ? Color.white : .primary)
            .padding(.horizontal, 10)
            .frame(height: 32)
            .background(selected ? Color.accentColor : .clear, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .font(.caption.weight(.semibold))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 10)
            .padding(.bottom, 5)
    }

    private func value(_ title: String, _ number: Int?, suffix: String = "", warning: Bool = false) -> some View {
        HStack {
            Text(title)
            Spacer()
            Text(number.map { "\($0)\(suffix)" } ?? "—")
                .monospacedDigit()
                .foregroundStyle(warning ? Color.orange : .secondary)
        }
        .frame(height: 27)
        .padding(.horizontal, 10)
    }
}

// MARK: - 接单概览与工单列表

struct WinSummary: View, Equatable {
    let count: Int?
    let median: Double?
    let best: Double?

    var body: some View {
        HStack(spacing: 20) {
            metric("抢到工单", count?.formatted() ?? "—", "单", "checkmark.circle.fill", .blue)
            Divider()
            metric("接手耗时中位数", duration(median), "ms", "timer", .indigo)
            Divider()
            metric("最快接手", duration(best), "ms", "bolt.fill", .teal)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 16)
        .padding(.horizontal, 18)
        .background(Color(nsColor: .windowBackgroundColor).opacity(0.68),
                    in: RoundedRectangle(cornerRadius: 13, style: .continuous))
    }

    private func duration(_ ms: Double?) -> String {
        ms.map { $0.formatted(.number.precision(.fractionLength(0...1))) } ?? "—"
    }

    private func metric(_ title: String, _ value: String, _ unit: String, _ symbol: String, _ color: Color) -> some View {
        HStack(spacing: 10) {
            Image(systemName: symbol)
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(color)
                .frame(width: 34, height: 34)
                .background(color.opacity(0.1), in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.caption).foregroundStyle(.secondary)
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(value).font(.system(size: 22, weight: .semibold, design: .rounded)).monospacedDigit()
                    if value != "—" { Text(unit).font(.callout).foregroundStyle(.secondary) }
                }
                .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

struct TicketTable: View, Equatable {
    let rows: [Ticket]
    let filter: TicketFilter
    let loadingMessage: String?

    var body: some View {
        Table(rows) {
            TableColumn("工单号") { ticket in
                Text(ticket.no)
                    .font(.system(size: 12, weight: .medium, design: .monospaced))
                    .truncationMode(.middle)
                    .textSelection(.enabled)
                    .help(ticket.no)
            }
            .width(min: 112, ideal: 126)
            TableColumn("结果") { ticket in
                resultLabel(ticket)
            }
            .width(min: 80, ideal: 84)
            TableColumn("入队时间") { ticket in
                Text(timeString(ticket.queuedAt)).monospacedDigit()
            }
            .width(min: 82, ideal: 92)
            TableColumn("确认 / 发现") { ticket in
                Text(timeString(ticket.markAt)).monospacedDigit()
            }
            .width(min: 82, ideal: 92)
            TableColumn("耗时") { ticket in
                Text(latencyText(ticket)).monospacedDigit()
                    .foregroundStyle(ticket.result == "win" ? Color.primary : .secondary)
            }
            .width(min: 94, ideal: 100)
            TableColumn("对手") { ticket in
                let name = ticket.competitor.flatMap { $0.isEmpty ? nil : $0 } ?? "—"
                Text(name)
                    .foregroundStyle(.secondary)
                    .help(name)
            }
            .width(min: 76, ideal: 92)
        }
        .lineLimit(1)
        .tableStyle(.inset(alternatesRowBackgrounds: !rows.isEmpty))
        .font(.system(size: 12))
        .environment(\.defaultMinListRowHeight, 32)
        .overlay {
            if rows.isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: filter.symbol).font(.system(size: 30, weight: .light))
                    Text(loadingMessage ?? (filter == .all ? "暂无工单记录" : "暂无\(filter.rawValue)的工单"))
                }
                .foregroundStyle(.secondary)
                .allowsHitTesting(false)
            }
        }
    }

    private func resultLabel(_ ticket: Ticket) -> some View {
        let color: Color
        let symbol: String
        switch ticket.result {
        case "win":
            color = .green
            symbol = "checkmark.circle.fill"
        case "lost":
            color = .orange
            symbol = "minus.circle.fill"
        case "skip":
            color = .secondary
            symbol = "arrow.turn.up.right"
        default:
            color = .secondary
            symbol = "clock"
        }
        return HStack(spacing: 5) {
            Image(systemName: symbol).foregroundStyle(color).accessibilityHidden(true)
            Text(ticket.resultLabel)
        }
    }

    private func latencyText(_ ticket: Ticket) -> String {
        if let ms = ticket.latencyMs {
            return ticket.result == "lost" ? "发现 +" + msString(ms) : msString(ms)
        }
        return ticket.stale == true ? "晚发现" : "—"
    }
}

struct ContentView: View {
    @EnvironmentObject var model: Model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var filter = TicketFilter.all
    @State private var autoRefresh = true
    @State private var visible = false

    var body: some View {
        HStack(spacing: 0) {
            Sidebar(status: model.status, refreshFailed: model.banner != nil,
                    history: model.history, filter: $filter, autoRefresh: $autoRefresh)
            Rectangle().fill(Color(nsColor: .separatorColor)).frame(width: 1)
            VStack(alignment: .leading, spacing: 0) {
                header
                    .padding(.horizontal, 22)
                    .padding(.vertical, 14)
                if let note = model.banner {
                    Label(note, systemImage: "exclamationmark.triangle.fill")
                        .font(.callout)
                        .lineLimit(2)
                        .help(note)
                        .foregroundStyle(.orange)
                        .padding(.horizontal, 22)
                        .padding(.bottom, 12)
                }
                WinSummary(count: model.status == nil ? nil : model.history.won.count,
                           median: model.history.median, best: model.history.best)
                    .equatable()
                    .padding(.horizontal, 22)
                    .padding(.bottom, 20)
                HStack(spacing: 7) {
                    Text(filter.rawValue).font(.headline)
                    if model.status != nil {
                        Text("\(model.history.rows(for: filter).count) 条")
                            .font(.callout).foregroundStyle(.secondary).monospacedDigit()
                    }
                }
                .padding(.horizontal, 22)
                .padding(.bottom, 10)
                TicketTable(rows: model.history.rows(for: filter), filter: filter, loadingMessage: loadingMessage)
                    .equatable()
                Divider()
                footer
            }
            .background(Color(nsColor: .controlBackgroundColor))
        }
        .frame(minWidth: 900, minHeight: 570)
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button(action: model.start) { Label("启动", systemImage: "play.fill").labelStyle(.titleAndIcon) }
                    .buttonStyle(.borderedProminent)
                    .tint(model.status?.running == true ? .green : .blue)
                    .disabled(model.busy)
                    .help(model.status?.running == true ? "当前正在运行" : "启动抢单")
                Button(action: model.stop) { Label("停止", systemImage: "stop.fill").labelStyle(.titleAndIcon) }
                    .buttonStyle(.bordered)
                    .tint(.red)
                    .disabled(model.busy || model.status?.running != true)
                    .help("停止抢单")
                Button(action: model.refresh) { Label("刷新", systemImage: "arrow.clockwise").labelStyle(.titleAndIcon) }
                    .disabled(model.busy)
                    .keyboardShortcut("r", modifiers: .command)
                    .help("刷新工单（⌘R）")
            }
        }
        .onAppear { updateVisibility() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeOcclusionStateNotification)) { _ in
            updateVisibility()
        }
        .task(id: visible && autoRefresh) {
            if visible && autoRefresh { await model.refreshWhileVisible() }
        }
    }

    private func updateVisibility() {
        visible = NSApp.occlusionState.contains(.visible)
    }

    private var loadingMessage: String? {
        guard model.lastRefresh == nil else { return nil }
        if model.busy { return "正在读取工单…" }
        return model.banner == nil ? "等待连接" : "未能读取工单，按 ⌘R 重试"
    }

    private var header: some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 12) {
                    Text("接单概览").font(.system(size: 24, weight: .semibold))
                    statusBadge
                }
                Group {
                    if model.busy {
                        Text("正在刷新…")
                    } else if let time = model.lastRefresh {
                        Text("上次更新 \(time.formatted(date: .omitted, time: .standard))")
                    } else if model.banner != nil {
                        Text("未获取到数据")
                    } else {
                        Text("等待数据")
                    }
                }
                .font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
            }
            Spacer()
            if let notice = model.winNotice {
                WinNoticeView(notice: notice, visible: visible, dismiss: model.dismissWinNotice)
                    .transition(.opacity)
            }
        }
        .frame(minHeight: 52)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: model.winNotice != nil)
    }

    /// 大号状态徽章：一眼看清插件是「运行中」还是「已停止」。
    private var statusBadge: some View {
        let known = model.status != nil
        let running = model.status?.running == true
        let color: Color = !known ? .secondary : (running ? .green : .red)
        let text = !known ? "连接中" : (running ? "运行中" : "已停止")
        return HStack(spacing: 6) {
            Circle().fill(color).frame(width: 10, height: 10)
            Text(text).font(.system(size: 14, weight: .bold)).foregroundStyle(color)
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 5)
        .background(color.opacity(0.15), in: Capsule())
    }

    private var footer: some View {
        HStack(spacing: 7) {
            Image(systemName: "info.circle")
            Text("丢失耗时按发现工单已被接手的时间计算。")
                .help("抢到耗时从入队算到确认接手。审核类工单的入队时刻通常接近审核接手时刻。")
            Spacer()
            if !model.actionNote.isEmpty { Text(model.actionNote) }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 18)
        .frame(height: 34)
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
