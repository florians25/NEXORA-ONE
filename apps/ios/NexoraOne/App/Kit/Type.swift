import CoreText
import SwiftUI

/// Schrift der App: IBM Plex Sans (SIL Open Font License), dieselbe wie im Kundenportal und in der Kasse
enum Typeface {
    @MainActor static func register() {
        for name in ["Regular", "Medium", "SemiBold", "Bold"] {
            if let url = Bundle.main.url(forResource: "IBMPlexSans-\(name)", withExtension: "ttf") { CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil) }
        }
    }
    fileprivate static func name(_ weight: Font.Weight) -> String {
        switch weight {
        case .bold, .heavy, .black: "IBMPlexSans-Bold"
        case .semibold: "IBMPlexSans-SmBld"
        case .medium: "IBMPlexSans-Medm"
        default: "IBMPlexSans"
        }
    }
    fileprivate static func size(_ style: Font.TextStyle) -> CGFloat {
        switch style {
        case .largeTitle: 32
        case .title: 27
        case .title2: 21
        case .title3: 19
        case .headline: 16
        case .callout, .body: 16
        case .subheadline: 14.5
        case .footnote: 13
        case .caption: 12.5
        case .caption2: 11.5
        default: 16
        }
    }
}

extension Font {
    /// Wächst mit der eingestellten Schriftgröße des Geräts.
    static func nx(_ style: Font.TextStyle, _ weight: Font.Weight? = nil) -> Font {
        .custom(Typeface.name(weight ?? (style == .headline ? .semibold : .regular)), size: Typeface.size(style), relativeTo: style)
    }
    /// Feste Größe für Tasten und Anzeigen der Kasse
    static func nx(fixed size: CGFloat, _ weight: Font.Weight = .regular) -> Font { .custom(Typeface.name(weight), fixedSize: size) }
}
