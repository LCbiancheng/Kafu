// 由 验证.command 与应用模型一起编译，仅回放模拟数据。
extension Model {
    func sample(_ rows: [[String:Any]], now: Int, partial: Bool = false) throws {
        var state: [String:Any] = ["chrome":"active","monitorAlive":true]
        if !partial {
            state["intervalMs"] = 500
            state["check"] = 2
            state["review"] = 0
            state["buildOk"] = true
            state["tokens"] = 44
            state["errors"] = 0
            state["pool"] = 2
        }
        let frame: [String: Any] = ["ok":true,"status":state,"serverEpochMs":now,"tickets":rows,"partial":partial]
        let snapshot = try Model.decodeSnapshot(try JSONSerialization.data(withJSONObject:frame)).get()
        apply(snapshot, action:"status")
    }
    func fail() { recordFailure(ShellError(message:"连接被关闭"), automatic:true, reading:true) }
}
@main struct Tests {
    static let today = Receipt.day(Date().timeIntervalSince1970 * 1000)
    static let t = (today * 86400 - 28800) * 1000
    static func row(_ id: Int,_ offset: Int,_ latency: Int = 150,_ result: String = "win") -> [String:Any] {
        ["no":"TP261214\(106030+id)", "result":result,"queuedAt":t+offset-latency,"markAt":t+offset,"latencyMs":latency,"competitor":result == "lost" ? "客服四季豆" : ""]
    }
    @MainActor static func main() throws {
        let domain = "test.grab.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName:domain)!
        defer { defaults.removePersistentDomain(forName: domain) }
        var notices = 0
        let m = Model(defaults:defaults, now:Date(timeIntervalSince1970:Double(t)/1000), onWin: { notices += 1 })
        let past = [row(1,-1),row(2,-10000),row(3,-2*86400000),row(6,-8*86400000)]
        try m.sample(past,now:t-1)
        precondition(m.stats.count == 0 && m.stats.week == 3 && notices == 0)
        let rows = past + [row(4,0,177),row(5,2000,135),row(7,4000,200,"lost")]
        try m.sample(rows,now:t+5000,partial:true)
        precondition(m.status?.intervalMs == 500 && m.status?.check == 2)
        precondition(m.stats.count == 2 && m.stats.week == 5 && m.stats.median == 156 && m.stats.best == 135)
        precondition(notices == 1 && m.history.lost.count == 1)
        print("PASS Shanghai midnight, weekly window, partial state, median and batch")
        var updates = 0
        let a = m.$history.dropFirst().sink { _ in updates += 1 }
        let b = m.$stats.dropFirst().sink { _ in updates += 1 }
        for i in 0..<100 { try m.sample(rows,now:t+5000+i) }
        precondition(updates == 0 && notices == 1)
        a.cancel(); b.cancel()
        try m.sample([],now:t+6000)
        try m.sample(rows,now:t+7000)
        precondition(m.stats.count == 2 && notices == 1)
        let relaunched = Model(defaults:defaults, onWin: { notices += 1 })
        precondition(relaunched.stats == m.stats)
        try relaunched.sample([row(4,3000,189)],now:t+9000)
        precondition(relaunched.stats.count == 2 && relaunched.stats.median == 156 && notices == 1)
        m.fail(); m.fail()
        precondition(m.banner == nil && m.reconnecting && m.history.all.count == 7)
        m.fail()
        precondition(m.banner != nil && m.stats.count == 2)
        try m.sample(rows+[row(8,9000,150)],now:t+10000,partial:true)
        precondition(m.banner == nil && !m.reconnecting && notices == 2 && m.stats.count == 3)
        print("PASS 100 repeats, log rollover, restart, retry, outage and recovery")
        let cold = Model(defaults:defaults, now:Date(timeIntervalSince1970:Double(t)/1000), onWin: { notices += 1 })
        cold.fail()
        try cold.sample(rows+[row(9,13000,201)],now:t+18000)
        precondition(notices == 3)
        precondition(cold.stats.count == 4 && cold.stats.counts[today-4] == nil)
        print("PASS new win during startup and days without snapshots")
    }
}
