import NexoraCore
import Observation
import SwiftUI
import UIKit

/// Was ein zweiter Bildschirm dem Kunden zeigt. Außerhalb der Kasse spiegelt das System wie gewohnt.
@MainActor @Observable
final class CustomerDisplay {
    enum Content: Equatable { case idle, bon(CustomerBon), paid(CustomerReceipt) }
    static let shared = CustomerDisplay()
    private var bon: CustomerBon?
    private var paid: CustomerReceipt?
    @ObservationIgnored weak var model: AppModel?
    @ObservationIgnored weak var registerLock: RegisterLock?
    @ObservationIgnored weak var appLock: AppLock?
    @ObservationIgnored private weak var window: UIWindow?
    @ObservationIgnored private var isOpen = false { didSet { window?.isHidden = !isOpen } }

    var company: String { if case .signedIn(let account) = model?.phase { account.tenantName } else { "" } }
    /// Gesperrt bleibt nur der Firmenname
    var content: Content {
        if company.isEmpty || registerLock?.isLocked == true || appLock?.isLocked == true { return .idle }
        if let paid { return .paid(paid) }
        return bon.map(Content.bon) ?? .idle
    }

    func open() { isOpen = true }
    func close() { (bon, paid, isOpen) = (nil, nil, false) }
    func show(_ cart: CashCart, _ preview: CashPreview?) { bon = CustomerBon(cart, preview) }
    /// Bleibt stehen, bis die Kasse zum nächsten Verkauf geht
    func show(_ receipt: CashReceipt) { paid = CustomerReceipt(receipt) }
    func show(link: String) { paid?.link = link }
    func next() { paid = nil }

    fileprivate func connect(_ new: UIWindow) {
        window = new
        new.isHidden = !isOpen
    }
}

/// Szene für USB-C, HDMI und AirPlay; eingetragen in Info.plist. Sie nimmt keine Eingaben an.
final class CustomerSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard session.role == .windowExternalDisplayNonInteractive, let screen = scene as? UIWindowScene else { return }
        let new = UIWindow(windowScene: screen)
        new.rootViewController = UIHostingController(rootView: CustomerScreen())
        window = new
        CustomerDisplay.shared.connect(new)
    }
    func sceneDidDisconnect(_ scene: UIScene) { window = nil }
}

extension UIApplication {
    /// Fenster der App auf dem Gerät selbst, nie das der Kundenanzeige
    var deviceScene: UIWindowScene? { connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.session.role == .windowApplication } }
}

/// Mit dem SDK von iOS 27 gebaut, verbindet das System den zweiten Bildschirm nur noch nach dieser Anmeldung.
struct CustomerSceneRequest: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> UIViewController {
        #if compiler(>=6.4)
        if #available(iOS 27.0, *) { return CustomerSceneController() }
        #endif
        return UIViewController()
    }
    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}

#if compiler(>=6.4)
@available(iOS 27.0, *)
private final class CustomerSceneController: UIViewController {
    private var registration: UISceneAccessoryRegistration?
    override func viewDidLoad() {
        super.viewDidLoad()
        view.isUserInteractionEnabled = false
        let configuration = UISceneConfiguration()
        configuration.delegateClass = CustomerSceneDelegate.self
        registration = registerSceneAccessory(.externalNonInteractive(sceneConfiguration: configuration))
    }
}
#endif
