import SwiftUI
import UIKit

/// Helles Glas über Inhalten, dunkles über Kamera und dunkelblauem Kopf
enum GlassTone { case light, dark }

/// Glasfläche der App. Ab iOS 26 mit dem Glas des Systems, davor aus Unschärfe, Lichtkante, Haarlinie und Schatten.
/// „Transparenz reduzieren“ macht daraus eine deckende Fläche, „Kontrast erhöhen“ zeichnet einen deutlichen Rand.
private struct GlassPlate: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var isSolid
    @Environment(\.colorSchemeContrast) private var contrast
    let corner: CGFloat
    let tone: GlassTone

    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: corner, style: .continuous) }

    @ViewBuilder func body(content: Content) -> some View {
        if isSolid {
            content.background(tone == .dark ? Theme.color(0x16283F, dark: 0x16283F) : Theme.panel, in: shape).overlay { edge(tone == .dark ? Color.white.opacity(0.6) : Theme.edge, 1) }
        } else if #available(iOS 26, *) {
            plate(content).overlay { if contrast == .increased { edge(tone == .dark ? .white : Theme.ink, 1) } }
        } else {
            content.background { material }.overlay { if contrast == .increased { edge(tone == .dark ? .white : Theme.ink, 1) } }
        }
    }

    @available(iOS 26, *) @ViewBuilder private func plate(_ content: Content) -> some View {
        if tone == .dark {
            // Dunkles Glas bleibt auch in heller Darstellung dunkel; sonst graut das System es über hellen Stellen aus
            content.background { Color.clear.glassEffect(.regular.tint(Self.slate.opacity(0.46)), in: shape).environment(\.colorScheme, .dark) }
        } else {
            content.glassEffect(.regular.tint(Theme.color(0xFFFFFF, dark: 0x1B2735).opacity(scheme == .dark ? 0.72 : 0.5)), in: shape)
        }
    }

    private var material: some View {
        let dark = tone == .dark, dim = dark || isNight
        let top: Color = .white.opacity(dark ? 0.38 : isNight ? 0.3 : 0.95), bottom: Color = .white.opacity(dim ? 0.12 : 0.35)
        let line: Color = dim ? Color.white.opacity(0.16) : Self.navy.opacity(0.1)
        return ZStack {
            shadow(dim ? Color.black.opacity(0.35) : Self.navy.opacity(0.16))
            shape.fill(.ultraThinMaterial).environment(\.colorScheme, dark ? .dark : scheme)
            shape.fill(dark ? Self.slate.opacity(0.46) : Theme.color(0xFFFFFF, dark: 0x1B2735).opacity(0.56))
            // Lichtkante: oben hell, unten schwach
            shape.strokeBorder(LinearGradient(colors: [top, bottom], startPoint: .top, endPoint: .bottom), lineWidth: 1)
            shape.strokeBorder(line, lineWidth: 0.5)
        }
        .allowsHitTesting(false)
    }
    /// Schatten nur außerhalb der Fläche, sonst dunkelte er das Glas selbst ab
    private func shadow(_ color: Color) -> some View {
        shape.fill(color).blur(radius: 15).offset(y: 10).mask { outside }
    }
    private var outside: some View {
        Rectangle().padding(-60).overlay { shape.blendMode(.destinationOut) }.compositingGroup()
    }
    private static let navy = Color(red: 10 / 255, green: 30 / 255, blue: 60 / 255), slate = Color(red: 22 / 255, green: 34 / 255, blue: 52 / 255)
    @Environment(\.colorScheme) private var scheme
    private var isNight: Bool { scheme == .dark }
    private func edge(_ color: Color, _ width: CGFloat) -> some View { shape.strokeBorder(color, lineWidth: width).allowsHitTesting(false) }
}

/// Nebeneinander schwebende Glasflächen; ab iOS 26 brechen sie das Licht gemeinsam.
struct GlassGroup<Content: View>: View {
    var spacing: CGFloat = 0
    @ViewBuilder let content: Content
    var body: some View {
        if #available(iOS 26, *) { GlassEffectContainer(spacing: spacing) { content } } else { content }
    }
}

extension View {
    func glass(_ corner: CGFloat = Theme.corner, tone: GlassTone = .light) -> some View { modifier(GlassPlate(corner: corner, tone: tone)) }
    /// Fläche eines Knopfs, der selbst auf Glas liegt: Glas auf Glas wäre kaum zu sehen
    func raised(_ corner: CGFloat = Theme.corner) -> some View {
        background(Theme.color(0xFFFFFF, dark: 0x33445A).opacity(0.86), in: .rect(cornerRadius: corner, style: .continuous))
            .shadow(color: Color(red: 10 / 255, green: 30 / 255, blue: 60 / 255).opacity(0.14), radius: 7, y: 4)
    }
}

/// Glasknopf mit Symbol oder kurzem Text, wie er im Kopf einer Seite schwebt
struct GlassButtonStyle: ButtonStyle {
    /// nil: Schrift in der Farbe des Inhalts
    var ink: Color?
    func makeBody(configuration: Configuration) -> some View { GlassFace(label: configuration.label, isPressed: configuration.isPressed, ink: ink) }
}
struct GlassFace<Label: View>: View {
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.glassTone) private var tone
    let label: Label
    let isPressed: Bool
    let ink: Color?
    var body: some View {
        label
            .font(.nx(.subheadline, .semibold)).lineLimit(1).minimumScaleFactor(0.8)
            .environment(\.symbolSize, 22)
            .foregroundStyle(tone == .dark ? Color.white : ink ?? Theme.ink)
            .opacity(isEnabled ? 1 : 0.5)
            .padding(.horizontal, 12).frame(minWidth: Theme.button, minHeight: Theme.button)
            .glass(tone: tone)
            .opacity(isPressed ? 0.7 : 1)
            .contentShape(Rectangle())
    }
}
extension EnvironmentValues {
    @Entry var glassTone = GlassTone.light
    /// Platz, den die schwebende Leiste der Bereiche unten verdeckt; in Blättern und bildschirmfüllenden Fenstern 0
    @Entry var tabSpace: CGFloat = 0
}

/// Dunkelblauer Kopf mit konzentrischen Ringen und einem Punkt in Cyan
struct Rings: View {
    /// Mittelpunkt, vom rechten Rand und von oben gemessen
    var right: CGFloat = 60, top: CGFloat = 70
    var body: some View {
        Canvas { context, size in
            let center = CGPoint(x: size.width - right, y: top)
            let circle = { (r: CGFloat) in Path(ellipseIn: CGRect(x: center.x - r, y: center.y - r, width: 2 * r, height: 2 * r)) }
            for r in [58, 118, 178] as [CGFloat] { context.stroke(circle(r), with: .color(Theme.ring), lineWidth: 26) }
            context.fill(circle(20), with: .color(Theme.spark))
        }
        .background(Theme.head)
        .clipped()
        .accessibilityHidden(true)
    }
}

// MARK: Statusleiste

/// Schriftfarbe der Statusleiste. Die oberste Seite bestimmt sie: weiß über Dunkelblau und Kamera, sonst nach Darstellung.
/// Ohne Navigationsleiste des Systems kennt SwiftUI dafür keinen Weg; ein leeres, nicht bedienbares Fenster übernimmt es.
@MainActor final class StatusBar {
    static let shared = StatusBar()
    private final class Holder: UIViewController {
        var isLight = false { didSet { if isLight != oldValue { setNeedsStatusBarAppearanceUpdate() } } }
        override var preferredStatusBarStyle: UIStatusBarStyle { isLight ? .lightContent : .default }
    }
    private var window: UIWindow?
    private let holder = Holder()
    private var pages: [(id: UUID, isLight: Bool)] = []

    func set(_ id: UUID, isLight: Bool) {
        if let index = pages.firstIndex(where: { $0.id == id }) { pages[index].isLight = isLight } else { pages.append((id, isLight)) }
        update()
    }
    func remove(_ id: UUID) { pages.removeAll { $0.id == id }; update() }
    private func update() {
        if window == nil, let scene = UIApplication.shared.deviceScene {
            let new = UIWindow(windowScene: scene)
            new.windowLevel = UIWindow.Level(rawValue: UIWindow.Level.normal.rawValue + 1)
            new.isUserInteractionEnabled = false
            new.accessibilityElementsHidden = true
            new.backgroundColor = .clear
            holder.view.backgroundColor = .clear
            new.rootViewController = holder
            new.isHidden = false
            window = new
        }
        holder.isLight = pages.last?.isLight == true
    }
}
private struct StatusBarContent: ViewModifier {
    @State private var id = UUID()
    let isLight: Bool
    func body(content: Content) -> some View {
        content.onAppear { StatusBar.shared.set(id, isLight: isLight) }.onDisappear { StatusBar.shared.remove(id) }
            .onChange(of: isLight) { _, new in StatusBar.shared.set(id, isLight: new) }
    }
}
extension View { func statusBar(isLight: Bool) -> some View { modifier(StatusBarContent(isLight: isLight)) } }

// MARK: Schwebende Leiste

/// Leiste über dem unteren Rand: links ein Stand, rechts die Knöpfe dazu
struct Dock<Content: View>: View {
    var leading: CGFloat = 22
    @ViewBuilder let content: Content
    var body: some View {
        HStack(spacing: 12) { content }
            .padding(.leading, leading).padding(.trailing, 8).padding(.vertical, 8).frame(maxWidth: .infinity, minHeight: 64)
            .glass(Theme.panelCorner)
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            .accessibilityElement(children: .contain).accessibilityIdentifier("dock")
    }
}

/// Knopf auf einer Glasleiste: gefüllt, still grau oder weiß erhaben
struct DockButtonStyle: ButtonStyle {
    enum Look { case solid(Tone), quiet, raised }
    @Environment(\.isEnabled) private var isEnabled
    let look: Look
    var height: CGFloat = 48
    var isWide = false
    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: Theme.corner, style: .continuous)
        configuration.label.labelStyle(.compact)
            .font(.nx(height >= 50 && isSolid ? .headline : .subheadline, .semibold)).lineLimit(1).minimumScaleFactor(0.75)
            .foregroundStyle(isSolid ? Color.white : Theme.ink)
            .padding(.horizontal, isIcon ? 0 : 16).frame(minWidth: height, maxWidth: isWide ? .infinity : nil, minHeight: height)
            .background { ZStack { face(shape); if isSolid { TopLight(corner: Theme.corner) } } }
            .opacity(isEnabled ? configuration.isPressed ? 0.75 : 1 : 0.5)
            .contentShape(Rectangle())
    }
    private var isSolid: Bool { if case .solid = look { true } else { false } }
    private var isIcon: Bool { if case .raised = look { true } else { false } }
    @ViewBuilder private func face(_ shape: RoundedRectangle) -> some View {
        switch look {
        case .solid(let tone): shape.fill(tone.fill)
        case .quiet: shape.fill(Theme.color(0x0A1E3C, dark: 0xFFFFFF).opacity(0.09))
        case .raised: Color.clear.raised()
        }
    }
}
extension View {
    func dockAct(_ look: DockButtonStyle.Look, height: CGFloat = 48, isWide: Bool = false) -> some View { buttonStyle(DockButtonStyle(look: look, height: height, isWide: isWide)) }
}
