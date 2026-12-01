import AppKit
import CoreGraphics
import Foundation

private struct Hardware: Equatable {
    let vendor: UInt32
    let model: UInt32
    let serial: UInt32

    static let hdr = Hardware(vendor: 7789, model: 30471, serial: 248990)
    static let ultrafine = Hardware(vendor: 7789, model: 23489, serial: 587036)
}

private struct Screen: Equatable {
    let id: CGDirectDisplayID
    let name: String
    let builtIn: Bool
    let hardware: Hardware
}

@MainActor private func activeScreens() -> [Screen]? {
    var screens: [Screen] = []
    for screen in NSScreen.screens {
        guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else {
            return nil
        }
        let id = number.uint32Value
        guard CGDisplayIsActive(id) != 0, !screens.contains(where: { $0.id == id }) else { return nil }
        screens.append(Screen(id: id, name: screen.localizedName, builtIn: CGDisplayIsBuiltin(id) != 0,
                              hardware: Hardware(vendor: CGDisplayVendorNumber(id), model: CGDisplayModelNumber(id),
                                                 serial: CGDisplaySerialNumber(id))))
    }
    return screens.isEmpty ? nil : screens.sorted { $0.id < $1.id }
}

private enum DisplayMode {
    case laptop, desk

    init?(_ screens: [Screen]) {
        let external = screens.filter { !$0.builtIn }
        guard screens.count - external.count == 1 else { return nil }
        if external.isEmpty {
            self = .laptop
        } else if external.count == 2, external.contains(where: { $0.hardware == .hdr }),
                  external.contains(where: { $0.hardware == .ultrafine }) {
            self = .desk
        } else {
            return nil
        }
    }
}

private struct Monitor: Decodable {
    let id: Int
    let name: String

    enum CodingKeys: String, CodingKey {
        case id = "monitor-id", name = "monitor-name"
    }
}

private struct Workspace: Decodable {
    let name: String
    let monitor: String
    let layout: String

    enum CodingKeys: String, CodingKey {
        case name = "workspace", monitor = "monitor-name", layout = "workspace-root-container-layout"
    }
}

private struct DisplayError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

private func monitorIDs(_ monitors: [Monitor], matching screens: [Screen]) throws -> [String: Int] {
    let names = Set(screens.map(\.name))
    var ids: [String: Int] = [:]
    for monitor in monitors {
        guard !monitor.name.isEmpty, ids.updateValue(monitor.id, forKey: monitor.name) == nil else {
            throw DisplayError("ambiguous AeroSpace monitor names")
        }
    }
    guard names.count == screens.count, Set(ids.keys) == names,
          Set(ids.values).count == ids.count, ids.values.allSatisfy({ $0 > 0 }) else {
        throw DisplayError("AeroSpace monitor inventory does not match active displays")
    }
    return ids
}

private func changes(for mode: DisplayMode, screens: [Screen], ids: [String: Int], workspaces: [Workspace]) throws
    -> (moves: [[String]], layouts: [[String]]) {
    let builtin = screens.first { $0.builtIn }!.name
    let hdr = screens.first { $0.hardware == .hdr && !$0.builtIn }?.name
    let ultrafine = screens.first { $0.hardware == .ultrafine && !$0.builtIn }?.name
    let destinations = mode == .desk ? [hdr!, ultrafine!, builtin, ultrafine!, hdr!] : Array(repeating: builtin, count: 5)
    let layout = mode == .desk ? "tiles" : "accordion"
    var moves: [[String]] = []
    var layouts: [[String]] = []
    for (index, destination) in destinations.enumerated() {
        let name = String(index + 1)
        let rows = workspaces.filter { $0.name == name }
        guard rows.count == 1, let workspace = rows.first, ids[workspace.monitor] != nil else {
            throw DisplayError("missing or ambiguous AeroSpace workspace \(name)")
        }
        if workspace.monitor != destination {
            guard mode == .desk else { throw DisplayError("workspace \(name) has not reached the built-in display") }
            moves.append(["move-workspace-to-monitor", "--workspace", name, String(ids[destination]!)])
        }
        if workspace.layout != "h_\(layout)" && workspace.layout != "v_\(layout)" {
            layouts.append(["layout", "--workspace", name, "--root", layout])
        }
    }
    return (moves, layouts)
}

// Keep applied state across notifications, not across departures. All calls are serialized on the main thread.
@MainActor private final class Reconciliation {
    let screens: () -> [Screen]?
    let isWork: () -> Bool
    let monitors: () throws -> [Monitor]
    let workspaces: () throws -> [Workspace]
    let mutate: ([String]) throws -> Void
    private var applied: DisplayMode?

    init(screens: @escaping () -> [Screen]?, isWork: @escaping () -> Bool,
         monitors: @escaping () throws -> [Monitor], workspaces: @escaping () throws -> [Workspace],
         mutate: @escaping ([String]) throws -> Void) {
        self.screens = screens
        self.isWork = isWork
        self.monitors = monitors
        self.workspaces = workspaces
        self.mutate = mutate
    }

    @discardableResult func observe() -> [Screen]? {
        guard let current = screens() else { return nil }
        if DisplayMode(current) != applied { applied = nil }
        return current
    }

    func attempt() throws {
        guard isWork() else { applied = nil; return }
        guard let expected = observe() else { throw DisplayError("active displays unavailable") }
        guard let mode = DisplayMode(expected), mode != applied else { return }
        let ids = try monitorIDs(monitors(), matching: expected)

        func nextChanges() throws -> (moves: [[String]], layouts: [[String]]) {
            try changes(for: mode, screens: expected, ids: ids, workspaces: workspaces())
        }

        func unchanged() throws {
            guard observe() == expected else { throw DisplayError("display topology changed during reconciliation") }
        }

        func send(_ command: [String]) throws -> Bool {
            // AeroSpace can renumber monitors independently of CoreGraphics display IDs.
            guard try monitorIDs(monitors(), matching: expected) == ids else {
                throw DisplayError("AeroSpace monitor IDs changed during reconciliation")
            }
            try unchanged()
            guard isWork() else { return false }
            try mutate(command)
            return true
        }

        var pending = try nextChanges()
        if !pending.moves.isEmpty {
            for command in pending.moves { if try !send(command) { return } }
            pending = try nextChanges()
            guard pending.moves.isEmpty else { throw DisplayError("workspace moves did not settle") }
        }
        if !pending.layouts.isEmpty {
            for command in pending.layouts { if try !send(command) { return } }
            pending = try nextChanges()
        }
        try unchanged()
        guard pending.moves.isEmpty, pending.layouts.isEmpty else { throw DisplayError("workspace layouts did not settle") }
        if isWork() { applied = mode }
    }
}

private func workProfile() -> Bool {
    let environment = ProcessInfo.processInfo.environment
    if let profile = environment["DOTFILES_PROFILE"], !profile.isEmpty { return profile == "work" }
    let home = environment["HOME"].map { URL(fileURLWithPath: $0, isDirectory: true) }
        ?? FileManager.default.homeDirectoryForCurrentUser
    guard let marker = try? Data(contentsOf: home.appendingPathComponent(".dotfiles_profile")) else { return false }
    return marker.prefix { $0 != 10 }.elementsEqual("work".utf8)
}

private struct AeroSpace {
    private var environment = ProcessInfo.processInfo.environment

    init() {
        environment["PATH"] = [environment["PATH"], "/opt/homebrew/bin:/usr/local/bin"]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ":")
    }

    @discardableResult func run(_ arguments: [String]) throws -> Data {
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["aerospace"] + arguments
        process.environment = environment
        process.standardOutput = output
        process.standardError = output
        try process.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            throw DisplayError("aerospace \(arguments.joined(separator: " ")) exited \(process.terminationStatus): " +
                               String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
        }
        return data
    }

    func monitors() throws -> [Monitor] {
        try JSONDecoder().decode([Monitor].self, from: run([
            "list-monitors", "--json", "--format", "%{monitor-id} %{monitor-name}",
        ]))
    }

    func workspaces() throws -> [Workspace] {
        try JSONDecoder().decode([Workspace].self, from: run([
            "list-workspaces", "--all", "--json", "--format", "%{workspace} %{workspace-root-container-layout} %{monitor-name}",
        ]))
    }
}

@MainActor private final class Listener {
    let reconciliation: Reconciliation
    private var pending: DispatchWorkItem?

    init(_ reconciliation: Reconciliation) { self.reconciliation = reconciliation }

    func screenChanged() {
        reconciliation.observe()
        schedule(retries: 10)
    }

    func reconcile(retries: Int) {
        do {
            try reconciliation.attempt()
        } catch {
            if retries > 0 {
                schedule(retries: retries - 1)
            } else {
                report(error)
            }
        }
    }

    private func schedule(retries: Int) {
        pending?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.reconcile(retries: retries) }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(500), execute: work)
    }
}

private func report(_ error: Error) {
    FileHandle.standardError.write(Data("aerospace work displays: \(error)\n".utf8))
}

@MainActor private func listen() throws {
    guard workProfile() else { return }
    let lockPath = FileManager.default.temporaryDirectory.appendingPathComponent("aerospace-work-displays.lock").path
    let lock = open(lockPath, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, S_IRUSR | S_IWUSR)
    guard lock >= 0 else { throw DisplayError("cannot open listener lock: \(String(cString: strerror(errno)))") }
    defer { close(lock) }
    if flock(lock, LOCK_EX | LOCK_NB) != 0 {
        guard errno == EWOULDBLOCK else { throw DisplayError("cannot lock listener: \(String(cString: strerror(errno)))") }
        return
    }

    guard let aerospace = NSRunningApplication.runningApplications(withBundleIdentifier: "bobko.aerospace").first else {
        throw DisplayError("AeroSpace is not running")
    }
    let quit = DispatchSource.makeProcessSource(identifier: aerospace.processIdentifier, eventMask: .exit, queue: .main)
    quit.setEventHandler { exit(EXIT_SUCCESS) }
    quit.activate()
    guard !aerospace.isTerminated else { return }

    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let cli = AeroSpace()
    let listener = Listener(Reconciliation(screens: activeScreens, isWork: { !aerospace.isTerminated && workProfile() },
                                           monitors: cli.monitors, workspaces: cli.workspaces, mutate: { try cli.run($0) }))
    let observer = NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification,
                                                           object: nil, queue: .main) { _ in
        MainActor.assumeIsolated { listener.screenChanged() }
    }
    defer { NotificationCenter.default.removeObserver(observer) }
    withExtendedLifetime(quit) {
        listener.reconcile(retries: 10)
        app.run()
    }
}

@MainActor private func selfTest() throws {
    let builtIn = Screen(id: 100, name: "Built-in", builtIn: true, hardware: Hardware(vendor: 1, model: 2, serial: 3))
    let hdr = Screen(id: 200, name: "LG HDR 4K", builtIn: false, hardware: .hdr)
    let ultrafine = Screen(id: 300, name: "LG ULTRAFINE", builtIn: false, hardware: .ultrafine)
    let substitute = Screen(id: 400, name: hdr.name, builtIn: false,
                            hardware: Hardware(vendor: 7789, model: 30471, serial: 999))
    let extra = Screen(id: 500, name: "Other display", builtIn: false, hardware: substitute.hardware)
    var screens = [builtIn]
    var monitors = [Monitor(id: 1, name: builtIn.name)]
    func rows(_ locations: [Screen], _ layouts: [String]) -> [Workspace] {
        zip(locations, layouts).enumerated().map { Workspace(name: String($0.offset + 1), monitor: $0.element.0.name,
                                                             layout: $0.element.1) }
    }
    let normalLayouts = ["h_tiles", "v_tiles", "h_accordion", "h_tiles", "v_accordion", "h_tiles"]
    var workspaces = rows(Array(repeating: builtIn, count: 6), normalLayouts)
    var commands: [[String]] = []
    var work = true
    var beforeMoves: (() -> Void)?
    var failInventory = false
    var failMutation = false
    func listener() -> Reconciliation {
        Reconciliation(screens: { screens }, isWork: { work }, monitors: { monitors }, workspaces: {
            if failInventory { throw DisplayError("inventory failed") }
            beforeMoves?()
            return workspaces
        }, mutate: { args in
            if failMutation { throw DisplayError("command failed") }
            commands.append(args)
            let index = Int(args[2])! - 1
            let workspace = workspaces[index]
            if args[0] == "layout" {
                workspaces[index] = Workspace(name: workspace.name, monitor: workspace.monitor,
                                              layout: String(workspace.layout.prefix(2)) + args[4])
            } else {
                let monitor = monitors.first { String($0.id) == args[3] }!
                workspaces[index] = Workspace(name: workspace.name, monitor: monitor.name, layout: workspace.layout)
            }
        })
    }
    func expect(_ expected: [[String]], _ scenario: String) {
        precondition(commands == expected, "\(scenario): expected \(expected), got \(commands)")
        commands.removeAll()
    }
    func layout(_ name: String, _ value: String) -> [String] { ["layout", "--workspace", name, "--root", value] }
    func move(_ name: String, _ id: String) -> [String] { ["move-workspace-to-monitor", "--workspace", name, id] }
    func rejects(_ listener: Reconciliation, _ scenario: String) {
        do { try listener.attempt() } catch { expect([], scenario); return }
        preconditionFailure("\(scenario) should fail without mutations")
    }

    let laptop = listener()
    try laptop.attempt()
    expect([layout("1", "accordion"), layout("2", "accordion"), layout("4", "accordion")], "laptop login")
    workspaces = rows(Array(repeating: builtIn, count: 6), normalLayouts)
    try laptop.attempt()
    expect([], "duplicate notification after manual layout change")

    let desk = listener()
    screens = [hdr, ultrafine, builtIn]
    monitors = [Monitor(id: 4, name: hdr.name), Monitor(id: 7, name: ultrafine.name), Monitor(id: 2, name: builtIn.name)]
    workspaces = rows([builtIn, builtIn, ultrafine, builtIn, builtIn, builtIn], normalLayouts)
    try desk.attempt()
    expect([move("1", "4"), move("2", "7"), move("3", "2"), move("4", "7"), move("5", "4"),
            layout("3", "tiles"), layout("5", "tiles")], "desk login")

    for unknown in [[hdr, builtIn], [ultrafine, builtIn], [hdr, ultrafine], [substitute, ultrafine, builtIn],
                    [hdr, ultrafine, extra, builtIn]] {
        screens = unknown
        try desk.attempt()
        expect([], "unknown display set \(unknown.map(\.id))")
    }
    screens = [builtIn]
    monitors = [Monitor(id: 1, name: builtIn.name)]
    workspaces = rows(Array(repeating: builtIn, count: 6), normalLayouts)
    try desk.attempt()
    expect([layout("1", "accordion"), layout("2", "accordion"), layout("4", "accordion")], "undock to laptop")

    screens = [builtIn, ultrafine, hdr]
    monitors = [Monitor(id: 9, name: ultrafine.name), Monitor(id: 1, name: builtIn.name), Monitor(id: 8, name: hdr.name)]
    failInventory = true
    rejects(desk, "failed inventory")
    failInventory = false
    failMutation = true
    rejects(desk, "failed move")
    failMutation = false
    try desk.attempt()
    expect([move("1", "8"), move("2", "9"), move("4", "9"), move("5", "8")] +
           (1...5).map { layout(String($0), "tiles") }, "reversed reconnect with new monitor IDs")

    screens = [hdr, builtIn]
    desk.observe() // The partial set can disappear before the debounce fires.
    screens = [builtIn, ultrafine, hdr]
    workspaces = rows([builtIn, ultrafine, builtIn, ultrafine, hdr, builtIn], Array(repeating: "v_tiles", count: 6))
    let saved = workspaces
    workspaces.remove(at: 4)
    rejects(desk, "missing managed workspace")
    workspaces = saved
    let validMonitors = monitors
    monitors[0] = Monitor(id: 9, name: hdr.name)
    rejects(desk, "ambiguous monitor names")
    monitors = validMonitors
    beforeMoves = { screens = [hdr, builtIn] }
    rejects(desk, "topology changed before first mutation")
    beforeMoves = nil
    screens = [builtIn, ultrafine, hdr]
    work = false
    try desk.attempt()
    expect([], "profile changed to personal")
    work = true
    try desk.attempt()
    expect([move("1", "8")], "desk departure and return reapplies misplaced workspace")
    print("AeroSpace display self-test passed")
}

MainActor.assumeIsolated {
    do {
        if CommandLine.arguments.dropFirst().first == "--self-test" {
            try selfTest()
        } else {
            try listen()
        }
    } catch {
        report(error)
        exit(EXIT_FAILURE)
    }
}
