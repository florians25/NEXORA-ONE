import LocalAuthentication
import NexoraCore
import SwiftUI

/// Verdeckt die ganze App, solange die Kasse gesperrt ist
struct RegisterLockView: View {
    @Environment(AppModel.self) private var model
    @Environment(RegisterLock.self) private var lock
    @Environment(\.verticalSizeClass) private var height
    @State private var pin = ""
    @State private var problem: String?
    @State private var isChecking = false
    @State private var isBlocked = false
    @State private var asksForSignOut = false

    private var person: String { if case .signedIn(let account) = model.phase { account.userName } else { "" } }

    var body: some View {
        ZStack {
            Theme.cover.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 24) {
                    LogoView(size: 72)
                    VStack(spacing: 6) {
                        Text(L("cash.lock.title")).font(.largeTitle.bold())
                        if !person.isEmpty { Text(person).font(.title3).opacity(0.8) }
                    }
                    if lock.hasPIN, !isBlocked { entry }
                    if let problem {
                        Text(problem).multilineTextAlignment(.center).foregroundStyle(Theme.color(0xFFB3B8, dark: 0xFFB3B8)).accessibilityIdentifier("lock.problem")
                    }
                    if lock.offersBiometry, !isBlocked {
                        Button { Task { await lock.unlockWithBiometry() } } label: {
                            Label(L(lock.biometry == .touchID ? "cash.lock.touchID" : "cash.lock.faceID"), systemImage: lock.biometry == .touchID ? "touchid" : "faceid").font(.title3).padding(.horizontal, 20).padding(.vertical, 12)
                        }
                        .buttonStyle(.bordered)
                    }
                    Button(L("signOut.action")) { asksForSignOut = true }.font(.subheadline).padding(.top, 8)
                }
                .tint(Color.white).foregroundStyle(Color.white)
                .frame(maxWidth: 420).padding(24).frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .hardwareKeys { key in
            switch key {
            case "return": Task { await check() }
            case "delete": if !pin.isEmpty { pin.removeLast() }
            default: press(key)
            }
        }
        .task { await lock.unlockWithBiometry() }
        .confirmationDialog(L("signOut.title"), isPresented: $asksForSignOut, titleVisibility: .visible) {
            Button(L("signOut.action"), role: .destructive) { Task { await model.signOut() } }
            Button(L("action.cancel"), role: .cancel) {}
        } message: {
            let waiting = model.state.open.count + model.waitingScans
            Text(waiting == 0 ? L("signOut.text") : L("signOut.pending", waiting))
        }
    }

    private var entry: some View {
        VStack(spacing: 16) {
            HStack(spacing: 14) {
                ForEach(0..<max(4, pin.count), id: \.self) { index in
                    Circle().fill(index < pin.count ? Color.white : Color.white.opacity(0.25)).frame(width: 18, height: 18)
                }
            }
            .frame(minHeight: 32)
            .accessibilityElement().accessibilityLabel(L("cash.lock.entered", pin.count))
            VStack(spacing: 10) {
                ForEach([["1", "2", "3"], ["4", "5", "6"], ["7", "8", "9"]], id: \.self) { row in HStack(spacing: 10) { ForEach(row, id: \.self) { figure($0) } } }
                HStack(spacing: 10) {
                    key(icon: "delete.left", name: L("cash.key.back"), isOff: pin.isEmpty) { pin.removeLast() }
                    figure("0")
                    key(icon: "lock.open.fill", name: L("lock.unlock"), isOff: !Cash.isPIN(pin), isStrong: true) { Task { await check() } }
                }
            }
            .disabled(isChecking)
        }
    }
    private func figure(_ digit: String) -> some View {
        Button { press(digit) } label: { Text(digit).font(.largeTitle.weight(.medium)).monospacedDigit().modifier(LockKey(height: keyHeight, fill: Color.white.opacity(0.14))) }
            .buttonStyle(PressStyle()).accessibilityIdentifier("pin.\(digit)")
    }
    private func key(icon: String, name: String, isOff: Bool, isStrong: Bool = false, press: @escaping @MainActor () -> Void) -> some View {
        Button { press() } label: { Image(systemName: icon).font(.title).modifier(LockKey(height: keyHeight, fill: isStrong ? Theme.fill : Color.white.opacity(0.06))) }
            .buttonStyle(PressStyle()).disabled(isOff).accessibilityLabel(name)
    }
    private var keyHeight: CGFloat { height == .compact ? 52 : 76 }

    private func press(_ digit: String) {
        guard !isChecking, !isBlocked, lock.hasPIN, digit != ",", pin.count < 8 else { return }
        problem = nil
        pin += digit
    }
    private func check() async {
        guard Cash.isPIN(pin), !isChecking, !isBlocked else { return }
        isChecking = true
        defer { isChecking = false }
        do { try await lock.unlock(pin: pin) } catch ClientError.signedOut {
            // Nach fünf falschen Eingaben beendet der Server die Anmeldung dieses Geräts
            (isBlocked, problem) = (true, L("cash.lock.blocked"))
        } catch let error as ServerError where error.status == 401 {
            (isBlocked, problem) = (true, L("cash.lock.blocked"))
        } catch { problem = Notice(error).text }
        pin = ""
    }
}

private struct LockKey: ViewModifier {
    let height: CGFloat
    let fill: Color
    func body(content: Content) -> some View {
        content.foregroundStyle(Color.white).frame(maxWidth: .infinity, minHeight: height).background(fill, in: RoundedRectangle(cornerRadius: 14)).contentShape(Rectangle())
    }
}

/// Einstellen der Sperre. Die PIN selbst entsteht in der Kasse am Computer: Der Server verlangt dafür eine gerade bestätigte Anmeldung.
struct RegisterLockSettings: View {
    @Environment(RegisterLock.self) private var lock
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        @Bindable var lock = lock
        Form {
            Section {
                Label(L(lock.hasPIN ? "cash.lock.pinSet" : "cash.lock.pinMissing"), systemImage: lock.hasPIN ? "checkmark.circle" : "exclamationmark.circle").labelStyle(.compact).foregroundStyle(lock.hasPIN ? Theme.good : Theme.wait)
            } footer: { Text(L("cash.lock.pinHint")) }
            if let biometry = lock.biometry {
                Section { Toggle(L(biometry == .touchID ? "cash.lock.touchID" : "cash.lock.faceID"), isOn: $lock.usesBiometry) } footer: { Text(L("cash.lock.biometryHint")) }
            }
            Section {
                Picker(L("cash.lock.after"), selection: $lock.minutes) { ForEach(RegisterLock.choices, id: \.self) { n in Text(n == 0 ? L("cash.lock.never") : L("cash.lock.minutes", n)).tag(n) } }
            } footer: { Text(L("cash.lock.afterHint")) }
            .disabled(!lock.canLock)
            Section { Button(L("cash.lock.now"), systemImage: "lock.fill") { dismiss(); lock.lock() } }.disabled(!lock.canLock)
        }
        .task { await lock.refresh() }
        .sheetActions(L("cash.lock.settings"), confirm: L("action.done")) { dismiss() }
    }
}

extension View {
    /// Ziffern, Komma, Löschen und Eingabe einer angeschlossenen Tastatur für Ansichten ohne Textfeld
    func hardwareKeys(_ press: @escaping @MainActor (String) -> Void) -> some View { modifier(HardwareKeys(press: press)) }
}
private struct HardwareKeys: ViewModifier {
    @FocusState private var hasFocus: Bool
    let press: @MainActor (String) -> Void
    func body(content: Content) -> some View {
        content
            .focusable().focusEffectDisabled().focused($hasFocus)
            .onAppear { hasFocus = true }
            .onKeyPress(phases: .down) { event in
                if event.key == .return { press("return"); return .handled }
                if event.key == .delete { press("delete"); return .handled }
                let text = event.characters == "." ? "," : event.characters
                guard ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", ","].contains(text) else { return .ignored }
                press(text)
                return .handled
            }
    }
}
