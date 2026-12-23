import SwiftUI
import Foundation
import QuartzCore

// MARK: - 数据模型

struct Payload: Decodable {
    let ok: Bool
    let partial: Bool?
    let serverEpochMs: Double?
    let status: Status
    var tickets: [Ticket]
    let handover: HandoverResult?
    let assignTargets: [AssignTarget]?
}

struct HandoverResult: Decodable, Equatable {
    let ok: Bool
    let ticketNo: String?
    let targetId: Int?
    let targetName: String?
    let message: String?
    let pushed: Bool?
    let channel: String?
    let channelName: String?
}

struct AssignTarget: Decodable, Equatable, Identifiable {
    let id: Int
    let name: String
    let short: String?
    let channelName: String?
    let configured: Bool?

    var menuLabel: String {
        let via = channelName.flatMap { $0.isEmpty ? nil : " · \($0)" } ?? ""
        return "\(name)\(via)" + (configured == false ? "（未配置通知）" : "")
    }
}

private let defaultAssignTargets = [
    AssignTarget(id: 54, name: "客服四季豆", short: "四季豆", channelName: "Bark", configured: true),
    AssignTarget(id: 55, name: "客服小羊", short: "小羊", channelName: "企业微信", configured: true),
]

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
    let loggedIn: Bool?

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
    /// 站点工单 ID（后端字段名是 id），交接接口需要它。
    let ticketId: String?
    var id: String { no }

    enum CodingKeys: String, CodingKey {
        case no, queuedAt, result, markAt, latencyMs, competitor, stale
        case ticketId = "id"
    }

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


    init(_ tickets: [Ticket] = []) {
        all = tickets
        won = all.filter { $0.result == "win" }
        lost = all.filter { $0.result == "lost" }
    }

    func rows(for filter: TicketFilter) -> [Ticket] {
        switch filter {
        case .all: return all
        case .won: return won
        case .lost: return lost
        }
    }
}

// 成功单只按确认时间归档，不用工单号里的日期或入队时间推断。
struct Receipt: Codable, Equatable {
    let no: String
    let markAt: Double
    let latencyMs: Double?

    var day: Int { Self.day(markAt) }
    static func day(_ epochMs: Double) -> Int { Int((epochMs / 1000 + 8 * 3600) / 86400) }
    static func date(_ day: Int) -> String {
        let date = Date(timeIntervalSince1970: Double(day) * 86400)
        let parts = Calendar(identifier: .gregorian).dateComponents(in: TimeZone(secondsFromGMT: 28800)!, from: date)
        return String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
    }
}

struct DailyStats: Equatable {
    let day: Int
    var count = 0
    var median: Double?
    var best: Double?
    var counts: [Int: Int] = [:]
    var week: Int { (0..<7).reduce(0) { $0 + (counts[day - $1] ?? 0) } }

    init(day: Int, ledger: WinLedger) {
        self.day = day
        for observed in ledger.observedDays { counts[observed] = 0 }
        var times = [Double]()
        for entry in ledger.receipts.values {
            counts[entry.day, default: 0] += 1
            if entry.day == day, let ms = entry.latencyMs, ms >= 0 { times.append(ms) }
        }
        count = counts[day] ?? 0
        times.sort()
        best = times.first
        if !times.isEmpty {
            median = (times[(times.count - 1) / 2] + times[times.count / 2]) / 2
        }
    }
}

struct WinLedger {
    private let defaults: UserDefaults
    private let key = "confirmedWins.v1"
    private let daysKey = "observedDays.v1"
    private(set) var observedDays: Set<Int>
    private(set) var receipts: [String: Receipt]

    init(defaults: UserDefaults) {
        self.defaults = defaults
        observedDays = Set(defaults.array(forKey: daysKey) as? [Int] ?? [])
        receipts = defaults.data(forKey: key).flatMap {
            try? JSONDecoder().decode([String: Receipt].self, from: $0)
        } ?? [:]
    }

    mutating func recordDay(_ day: Int) -> Bool {
        guard observedDays.insert(day).inserted else { return false }
        defaults.set(Array(observedDays), forKey: daysKey)
        return true
    }

    mutating func merge(_ entries: [Receipt]) -> Bool {
        var changed = false
        for entry in entries where !entry.no.isEmpty && entry.markAt > 0 {
            if let old = receipts[entry.no] {
                if old.markAt < entry.markAt || (old.markAt == entry.markAt && (old.latencyMs != nil || entry.latencyMs == nil)) { continue }
            }
            receipts[entry.no] = entry
            changed = true
        }
        if changed, let data = try? JSONEncoder().encode(receipts) { defaults.set(data, forKey: key) }
        return changed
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
    @Published private(set) var history = TicketHistory()
    @Published var busy = false
    @Published var banner: String?
    @Published var lastRefresh: Date?
    @Published var actionNote: String = ""
    @Published var assignMessage: String?
    @Published var handed: [String: String] = [:]
    @Published private(set) var assignTargets: [AssignTarget] = defaultAssignTargets
    private let onWin: () -> Void

    @Published private(set) var stats: DailyStats
    @Published private(set) var reconnecting = false
    private var ledger: WinLedger
    private var lastRequestAt: ContinuousClock.Instant?
    private var lastFullAt: ContinuousClock.Instant?
    private var failures = 0
    private var inFlight = false
    private var queuedAction: String?
    private let sessionStart: Double
    private var seenWins = Set<String>()
    private let host = "ubuntu@152.32.233.173"

    init(defaults: UserDefaults = .standard, now: Date = Date(), onWin: @escaping () -> Void = {}) {
        self.onWin = onWin
        let stored = WinLedger(defaults: defaults)
        ledger = stored
        sessionStart = now.timeIntervalSince1970 * 1000
        stats = DailyStats(day: Receipt.day(sessionStart), ledger: stored)
    }

    func refresh() { call("status") }
    func start() { call("start") }
    func stop() { call("stop") }
    func handover(_ ticket: Ticket, toAdminId: Int) {
        guard let tid = ticket.ticketId, !tid.isEmpty else {
            assignMessage = "缺少工单 ID，无法指派"
            return
        }
        call("handover \(tid) \(toAdminId)")
    }

    // 调度从上次请求开始计时。自动同步不会反复禁用工具栏或闪烁加载文案。
    func syncLoop() async {
        while !Task.isCancelled {
            updateDay()
            let interval: Duration = failures >= 6 ? .seconds(9) : .seconds(3)
            let due = lastRequestAt?.advanced(by: interval) ?? .now
            if due <= .now && !inFlight {
                let full = lastFullAt.map { $0.duration(to: .now) >= .seconds(30) } ?? true
                call(full && failures == 0 ? "status" : "quick", automatic: true)
            }
            let scheduled = lastRequestAt?.advanced(by: interval) ?? .now
            let next = max(ContinuousClock.now.advanced(by: .milliseconds(300)), scheduled)
            do { try await Task.sleep(until: next, tolerance: .milliseconds(100), clock: .continuous) }
            catch { return }
        }
    }

    func updateDay(force: Bool = false) {
        let today = Receipt.day(Date().timeIntervalSince1970 * 1000)
        if force || today != stats.day {
            stats = DailyStats(day: today, ledger: ledger)
        }
    }

    private func observeWins() {
        // 按本次启动时间识别新单，首次连接耗时较长时也能补报。先判断，再写入本地账本。
        let fresh = history.won.contains { ticket in
            guard ledger.receipts[ticket.no] == nil, !seenWins.contains(ticket.no) else { return false }
            if let at = ticket.markAt { return at >= sessionStart }
            return lastRefresh != nil
        }
        seenWins.formUnion(history.won.map(\.no))
        if fresh { onWin() }
    }

    // 轻量同步直接读取扩展已保存的活动，不访问业务站点，不更改服务器文件。
    private static let quickCommand = #"""
    cd /home/ubuntu/grab && timeout 4s python3 -B - <<'PY'
    import json, time
    import app_backend as backend
    # 只取后台已有活动，不触发队列查询或构建检查。
    backend.EXPR = """(async()=>{const g=await chrome.storage.local.get('recentActivity');
    const d=globalThis.grabAssistantPollDiagnostics?.();
    return JSON.stringify({activity:g.recentActivity||[],alive:!!d?.alive});})()"""
    state = backend.active("grab-chrome")
    snap = backend.page_snapshot() if state == "active" else {}
    print(json.dumps({"ok":state in ("active","inactive","failed") and (state!="active" or "activity" in snap),
        "serverEpochMs":int(time.time()*1000), "status":{"chrome":state, "monitorAlive":snap.get("alive",False)},
        "tickets":backend.build_tickets(snap.get("activity",[])),"partial":True},separators=(",",":")))
    PY
    """#

    private func call(_ action: String, automatic: Bool = false) {
        if inFlight {
            if !automatic && queuedAction == nil {
                queuedAction = action
                busy = true
            }
            return
        }
        inFlight = true
        lastRequestAt = .now
        if action != "quick" { lastFullAt = lastRequestAt }
        if !automatic || status == nil { busy = true }
        let reading = action == "quick" || action == "status"
        let remote = action == "quick" ? Self.quickCommand :
            "timeout \(reading ? 5 : 45)s python3 /home/ubuntu/grab/app_backend.py \(action)"
        let password = "liu03260597"
        let args = ["-e", "/usr/bin/ssh", "-T", "-o", "StrictHostKeyChecking=yes",
                    "-o", "ConnectTimeout=5", "-o", "ServerAliveInterval=3", "-o", "ServerAliveCountMax=2",
                    "-o", "ControlMaster=auto", "-o", "ControlPath=~/.ssh/grab-%C",
                    "-o", "ControlPersist=120", "-o", "LogLevel=ERROR", host, remote]
        Task {
            let result = await Task.detached(priority: .utility) {
                Self.shell(password, args, timeout: reading ? 9 : 55)
            }.value
            self.inFlight = false
            if self.busy { self.busy = false }
            switch result {
            case .success(let payload):
                self.apply(payload, action: action)
            case .failure(let err):
                self.recordFailure(err, automatic: automatic, reading: reading)
            }
            if let next = self.queuedAction {
                self.queuedAction = nil
                self.call(next)
            }
        }
    }

    private func recordFailure(_ error: ShellError, automatic: Bool, reading: Bool) {
        failures += 1
        if !reconnecting { reconnecting = true }
        if !actionNote.isEmpty { actionNote = "" }
        // 不重放启动、停止命令。自动读取在下一次定时同步时重试。
        if !reading { banner = "操作结果尚未确认，请刷新核对。\(error.message)" }
        else if !automatic || failures >= 3 {
            let prefix = lastRefresh == nil ? "同步暂时不可用" : "同步中断，保留上次数据"
            let text = "\(prefix) · \(error.message)"
            if banner != text { banner = text }
        }
    }

    private func apply(_ payload: Payload, action: String) {
        if banner != nil { banner = nil }
        failures = 0
        if reconnecting { reconnecting = false }
        var state = payload.status
        if payload.partial == true, let old = status, old.chrome == state.chrome {
            state = Status(chrome: state.chrome, monitorAlive: state.monitorAlive, intervalMs: old.intervalMs,
                           errors: old.errors, buildOk: old.buildOk, check: old.check, review: old.review,
                           tokens: old.tokens, pool: old.pool, loggedIn: old.loggedIn)
        }
        if status != state { status = state }
        if let targets = payload.assignTargets, !targets.isEmpty { assignTargets = targets }
        let day = Receipt.day(payload.serverEpochMs ?? Date().timeIntervalSince1970 * 1000)
        var statsChanged = ledger.recordDay(day)
        let changed = history.all != payload.tickets
        if changed {
            history = TicketHistory(payload.tickets)
            observeWins()
            let receipts = history.won.compactMap { ticket -> Receipt? in
                guard let time = ticket.markAt else { return nil }
                return Receipt(no: ticket.no, markAt: time, latencyMs: ticket.latencyMs)
            }
            if ledger.merge(receipts) { statsChanged = true }
        }
        updateDay(force: statsChanged)
        lastRefresh = Date()
        if let h = payload.handover {
            if h.ok {
                let target = h.targetName ?? "目标客服"
                let tno = h.ticketNo ?? ""
                if !tno.isEmpty { handed[tno] = target }
                var message = "已把 \(tno.isEmpty ? "该单" : tno) 交接给 \(target)"
                let channel = h.channelName ?? ""
                if h.pushed == true {
                    message += channel.isEmpty ? "，已通知对方" : "，已发 \(channel) 通知"
                } else {
                    message += channel.isEmpty ? "，但对方通知未配置" : "，但 \(channel) 通知未发出"
                }
                assignMessage = message
            } else {
                assignMessage = "交接失败：\(h.message ?? "未知错误")"
            }
        }
        switch action {
        case "start": actionNote = "已发送启动命令"
        case "stop": actionNote = "已停止抢单"
        default:
            if !actionNote.isEmpty { actionNote = "" }
        }
    }

    nonisolated private static func shell(_ password: String, _ args: [String], timeout: Double) -> Result<Payload, ShellError> {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/opt/homebrew/bin/sshpass")
        proc.arguments = args
        proc.environment = ProcessInfo.processInfo.environment.merging(["SSHPASS": password]) { _, new in new }
        proc.standardInput = FileHandle.nullDevice
        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = pipe
        do { try proc.run() } catch { return .failure(ShellError(message: error.localizedDescription)) }

        // 同时读取命令输出和错误，避免管道写满。对卡死的 SSH 会话设置总时限。
        let deadline = ContinuousClock.now.advanced(by: .seconds(timeout))
        let handle = pipe.fileHandleForReading
        var fd = pollfd(fd: handle.fileDescriptor, events: Int16(POLLIN), revents: 0)
        var data = Data()
        while true {
            if ContinuousClock.now >= deadline {
                if proc.isRunning { proc.terminate() }
                return .failure(ShellError(message: "读取超时"))
            }
            let result = poll(&fd, 1, 250)
            if result == 0 || (result == -1 && errno == EINTR) { continue }
            guard result > 0, let chunk = try? handle.read(upToCount: 65536), !chunk.isEmpty else { break }
            data.append(chunk)
        }
        proc.waitUntilExit()
        if proc.terminationStatus != 0 || data.isEmpty {
            let detail = String(decoding: data.prefix(512), as: UTF8.self)
            let reason: String
            if detail.contains("Permission denied") { reason = "服务器登录失败" }
            else if detail.contains("Host key verification failed") { reason = "服务器身份校验失败" }
            else if proc.terminationStatus == 124 || detail.contains("timed out") { reason = "读取超时" }
            else if detail.contains("Connection closed") || detail.contains("reset by peer") { reason = "连接被关闭" }
            else { reason = "未收到有效响应（\(proc.terminationStatus)）" }
            return .failure(ShellError(message: reason))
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
            if payload.status.running && payload.status.monitorAlive != true && payload.tickets.isEmpty && payload.status.intervalMs == nil {
                return .failure(ShellError(message: "暂未读到监控页面"))
            }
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
    f.timeZone = TimeZone(secondsFromGMT: 28800)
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

// MARK: - 桌面提醒

// 只接收一次提示事件，浮窗不接触工单号、数量或业务文案。
@MainActor
final class M4Notice: NSPanel {
    static let shared = M4Notice()
    static let message = "M4提示......."
    private var dismissal: Task<Void, Never>?

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    private init() {
        let bounds = NSRect(x: 0, y: 0, width: 318, height: 72)
        super.init(contentRect: bounds, styleMask: [.borderless, .nonactivatingPanel],
                   backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        isExcludedFromWindowsMenu = true
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        hidesOnDeactivate = false
        canHide = false
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
        animationBehavior = .none

        let card = NSVisualEffectView(frame: bounds)
        card.material = .popover
        card.blendingMode = .behindWindow
        card.state = .active
        card.wantsLayer = true
        card.layer?.cornerRadius = 18
        card.layer?.cornerCurve = .continuous
        card.layer?.masksToBounds = true
        contentView = card

        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.frame = NSRect(x: 13, y: 12, width: 48, height: 48)
        icon.setAccessibilityElement(false)
        card.addSubview(icon)

        let label = NSTextField(labelWithString: Self.message)
        label.font = .systemFont(ofSize: 15, weight: .semibold)
        label.sizeToFit()
        label.setFrameOrigin(NSPoint(x: 72, y: floor((bounds.height - label.frame.height) / 2)))
        card.addSubview(label)

        let close = NSButton(image: NSImage(systemSymbolName: "xmark.circle.fill",
                                           accessibilityDescription: "关闭")!,
                             target: self, action: #selector(dismiss))
        close.isBordered = false
        close.contentTintColor = .secondaryLabelColor
        close.imagePosition = .imageOnly
        close.frame = NSRect(x: bounds.width - 42, y: 22, width: 28, height: 28)
        card.addSubview(close)
    }

    func show() {
        let pointer = NSEvent.mouseLocation
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(pointer) }) ?? NSScreen.main else { return }
        let area = screen.visibleFrame
        setFrameTopLeftPoint(NSPoint(x: area.maxX - frame.width - 16, y: area.maxY - 14))
        orderFrontRegardless()

        // 重叠的提示复用同一窗口，只延长停留时间。
        dismissal?.cancel()
        dismissal = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(6)) } catch { return }
            self?.dismiss()
        }
    }

    @objc private func dismiss() {
        dismissal?.cancel()
        dismissal = nil
        orderOut(nil)
    }
}

// MARK: - 侧栏

struct Sidebar: View {
    let status: Status?
    let refreshFailed: Bool
    let reconnecting: Bool
    let history: TicketHistory
    @Binding var filter: TicketFilter
    @Binding var autoRefresh: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            serviceState
                .padding(.horizontal, 9)
                .padding(.bottom, 22)
            sectionTitle("近期工单")
            ForEach(TicketFilter.allCases) { item in
                filterButton(item)
            }
            sectionTitle("队列数量").padding(.top, 20)
            value("需核对", status?.check)
            value("待审核", status?.review)
            sectionTitle("运行状态").padding(.top, 20)
            loginValue
            value("服务器查单", status?.intervalMs, suffix: " ms")
                .help("服务器检查队列的间隔，与本机同步频率相互独立。")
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
                    Text("工单 3 秒 · 概况 30 秒").font(.caption).foregroundStyle(.secondary)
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
        if refreshFailed || reconnecting {
            title = refreshFailed ? "同步中断" : "正在重连"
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

    /// 登录状态行：已登录（绿）/ 已丢失（红），与顶栏徽章联动。
    private var loginValue: some View {
        let ok = status?.loggedIn
        let color: Color = ok == true ? .green : (ok == false ? .red : .secondary)
        let text = ok == nil ? "—" : (ok! ? "已登录" : "已丢失")
        return HStack {
            Text("登录状态")
            Spacer()
            Text(text)
                .monospacedDigit()
                .foregroundStyle(color)
        }
        .frame(height: 27)
        .padding(.horizontal, 10)
        .help("登录态约 24 小时失效；丢失后服务器看门狗每 5 分钟自动重新登录。")
    }
}

// MARK: - 接单概览与工单列表

struct DailyOverview: View, Equatable {
    let stats: DailyStats
    @State private var showingDays = false

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.stats == rhs.stats }

    var body: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 3) {
                Text("近 7 天").font(.caption).foregroundStyle(.secondary)
                Text("\(stats.week) 单").font(.headline).monospacedDigit()
            }
            .frame(width: 70, alignment: .leading)
            Divider().frame(height: 28)
            ForEach(0..<7, id: \.self) { index in
                dayCell(offset: 6 - index)
            }
            Button { showingDays.toggle() } label: {
                Label("每日明细", systemImage: "calendar")
            }
            .buttonStyle(.borderless)
            .fixedSize()
            .popover(isPresented: $showingDays, arrowEdge: .bottom) { details }
        }
    }

    private func dayCell(offset: Int) -> some View {
        let day = stats.day - offset
        let date = Receipt.date(day)
        let label = String(date.suffix(5)).replacingOccurrences(of: "-", with: "/")
        let amount = stats.counts[day] ?? 0
        let color: Color = offset == 0 ? .accentColor : (amount == 0 ? .secondary : .primary)
        return VStack(spacing: 3) {
            Text(offset == 0 ? "今天" : offset == 1 ? "昨天" : label)
                .font(.caption)
                .foregroundStyle(offset == 0 ? Color.accentColor : .secondary)
            Text(stats.counts[day]?.formatted() ?? "—").font(.system(size: 14, weight: .semibold, design: .rounded))
                .foregroundStyle(color)
        }
        .frame(maxWidth: .infinity, minHeight: 43)
        .background(offset == 0 ? Color.accentColor.opacity(0.1) : .clear, in: RoundedRectangle(cornerRadius: 8))
        .help(stats.counts[day] == nil ? "\(date) · 无同步记录" : "\(date) · 已记录 \(amount) 单")
    }

    private var details: some View {
        let first = min(stats.counts.keys.min() ?? stats.day, stats.day - 6)
        let peak = max(1, stats.counts.values.max() ?? 0)
        return VStack(alignment: .leading, spacing: 10) {
            Text("每日抢到单数").font(.headline)
            Text("按北京时间的接手日期统计，同一工单只计一次。「—」表示当天没有同步记录。")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Divider()
            ScrollView {
                LazyVStack(spacing: 9) {
                    ForEach(0..<(stats.day - first + 1), id: \.self) { index in
                        detailRow(day: stats.day - index, peak: peak)
                    }
                }
            }
            .frame(height: 228)
        }
        .padding(18).frame(width: 344)
    }

    private func detailRow(day: Int, peak: Int) -> some View {
        let n = stats.counts[day] ?? 0
        return HStack {
            Text(Receipt.date(day)).monospacedDigit()
            Spacer()
            ProgressView(value: Double(n), total: Double(peak)).frame(width: 110)
            Text(stats.counts[day] == nil ? "—" : "\(n) 单").monospacedDigit().frame(width: 60, alignment: .trailing)
        }
    }
}

struct WinSummary: View, Equatable {
    let count: Int?
    let median: Double?
    let best: Double?

    var body: some View {
        HStack(spacing: 20) {
            metric("今日抢到", count?.formatted() ?? "—", "单", "checkmark.circle.fill", .blue)
            Divider()
            metric("今日耗时中位数", duration(median), "ms", "timer", .indigo)
            Divider()
            metric("今日最快", duration(best), "ms", "bolt.fill", .teal)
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
    let handed: [String: String]
    @EnvironmentObject private var model: Model

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.rows == rhs.rows && lhs.filter == rhs.filter
            && lhs.loadingMessage == rhs.loadingMessage && lhs.handed == rhs.handed
    }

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
                    .help(ticket.queuedAt.map { Receipt.date(Receipt.day($0)) } ?? "—")
            }
            .width(min: 82, ideal: 92)
            TableColumn("确认 / 发现") { ticket in
                Text(timeString(ticket.markAt)).monospacedDigit()
                    .help(ticket.markAt.map { Receipt.date(Receipt.day($0)) } ?? "—")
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
            TableColumn("指派") { ticket in
                if ticket.result == "win", ticket.ticketId?.isEmpty == false {
                    if let name = handed[ticket.no] {
                        Text("已转 \(name)").foregroundStyle(.secondary)
                    } else {
                        Menu {
                            ForEach(model.assignTargets) { target in
                                Button(target.menuLabel) { model.handover(ticket, toAdminId: target.id) }
                            }
                        } label: {
                            Label("指派", systemImage: "arrow.turn.up.right")
                        }
                        .menuStyle(.borderlessButton)
                        .fixedSize()
                        .disabled(model.busy)
                        .help("把这张工单交接给对应客服")
                    }
                } else {
                    Text("—").foregroundStyle(.secondary)
                }
            }
            .width(min: 88, ideal: 96)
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
    @State private var filter = TicketFilter.all
    @State private var autoRefresh = true

    var body: some View {
        HStack(spacing: 0) {
            Sidebar(status: model.status, refreshFailed: model.banner != nil, reconnecting: model.reconnecting,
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
                WinSummary(count: model.stats.counts[model.stats.day],
                           median: model.stats.median, best: model.stats.best)
                    .equatable()
                    .padding(.horizontal, 22)
                    .padding(.bottom, 9)
                DailyOverview(stats: model.stats)
                    .equatable()
                    .padding(.horizontal, 22)
                    .padding(.bottom, 15)
                HStack(spacing: 7) {
                    Text(filter.rawValue).font(.headline)
                    if model.status != nil {
                        Text("近期 \(model.history.rows(for: filter).count) 条")
                            .font(.callout).foregroundStyle(.secondary).monospacedDigit()
                    }
                }
                .padding(.horizontal, 22)
                .padding(.bottom, 10)
                TicketTable(rows: model.history.rows(for: filter), filter: filter,
                            loadingMessage: loadingMessage, handed: model.handed)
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
        .onAppear { model.updateDay() }
        .onReceive(NotificationCenter.default.publisher(for: NSNotification.Name.NSCalendarDayChanged)) { _ in
            model.updateDay()
        }
        .task(id: autoRefresh) {
            if autoRefresh { await model.syncLoop() }
        }
        .alert("指派结果", isPresented: Binding(
            get: { model.assignMessage != nil },
            set: { if !$0 { model.assignMessage = nil } }
        )) {
            Button("好") { model.assignMessage = nil }
        } message: {
            Text(model.assignMessage ?? "")
        }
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
                    loginBadge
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
        }
        .frame(minHeight: 52)
    }

    /// 大号状态徽章：一眼看清插件是「运行中」还是「已停止」。
    private var statusBadge: some View {
        let known = model.status != nil
        let running = model.status?.running == true
        let stale = model.banner != nil || model.reconnecting
        let color: Color = stale ? .orange : !known ? .secondary : (running ? .green : .red)
        let text = stale ? (model.banner != nil ? "状态待确认" : "正在重连") : !known ? "连接中" : (running ? "运行中" : "已停止")
        return HStack(spacing: 6) {
            Circle().fill(color).frame(width: 10, height: 10)
            Text(text).font(.system(size: 14, weight: .bold)).foregroundStyle(color)
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 5)
        .background(color.opacity(0.15), in: Capsule())
    }

    /// 登录状态徽章：绿色=已登录，红色=登录已丢失（服务器看门狗会自动重登）。
    private var loginBadge: some View {
        let known = model.status?.loggedIn != nil
        let ok = model.status?.loggedIn == true
        let color: Color = !known ? .secondary : (ok ? .green : .red)
        let text = !known ? "登录…" : (ok ? "已登录" : "登录丢失")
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
            Text("按北京时间统计本机记录的成功单，离线期间可能漏记。")
                .help("今日耗时只计算有有效耗时的成功单。丢失耗时从入队算到发现工单已被接手。")
            Spacer()
            if !model.actionNote.isEmpty { Text(model.actionNote) }
            else if !autoRefresh { Text("自动刷新已关") }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 18)
        .frame(height: 34)
    }
}

@main
struct GrabApp: App {
    @StateObject private var model = Model(onWin: { M4Notice.shared.show() })
    var body: some Scene {
        WindowGroup("M4") {
            ContentView().environmentObject(model)
        }
        .defaultSize(width: 1040, height: 760)
        .commands { CommandGroup(replacing: .newItem) {} }
    }
}
