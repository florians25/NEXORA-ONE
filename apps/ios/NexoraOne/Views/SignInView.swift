import AuthenticationServices
import NexoraCore
import SwiftUI
import UIKit

struct SignInView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @AppStorage("server") private var server = ""

    var body: some View {
        NavigationStack {
            Page {
                Card {
                    VStack(spacing: 12) {
                        LogoView(size: 64)
                        Text(L("signIn.title")).font(.nx(.title2, .semibold))
                        Text(L("signIn.text")).font(.nx(.subheadline)).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity).padding(.vertical, 8)
                }
                Card {
                    TextField(L("signIn.server"), text: $server, prompt: Text(verbatim: "nexora.example.com"))
                        .keyboardType(.URL).textContentType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .submitLabel(.go).onSubmit(signIn).accessibilityIdentifier("server")
                } header: { Text(L("signIn.server")) } footer: { Text(L("signIn.serverHint")) }
                Card {
                    Button(action: signIn) {
                        if model.isSigningIn { ProgressView().accessibilityLabel(L("state.loading")) } else { Text(L("signIn.action")) }
                    }
                    .prominent().controlSize(.large)
                    .disabled(model.isSigningIn || server.trimmingCharacters(in: .whitespaces).isEmpty)
                    .accessibilityIdentifier("signIn")
                }
            }
            .screen("Nexora One", leading: .none)
        }
        .ask(L("signIn.foreignTitle"), isPresented: Binding(get: { model.foreignOperations != nil }, set: { if !$0, model.foreignOperations != nil { model.allowDiscardingForeign(false) } })) {
            Button(L("signIn.foreignDiscard"), role: .destructive) {
                model.allowDiscardingForeign(true)
                signIn()
            }
            Button(L("action.cancel"), role: .cancel) { model.allowDiscardingForeign(false) }
        } message: { Text(L("error.foreignOperations", model.foreignOperations ?? 0)) }
    }

    private func signIn() {
        #if DEBUG
        let local = true
        #else
        let local = false
        #endif
        do {
            let request = AuthorizationRequest(server: try ServerAddress(server, allowsLocalHTTP: local), deviceName: UIDevice.current.model, sha256: systemSHA256)
            Task {
                await model.signIn(request) { url in
                    do { return try await webAuthenticationSession.authenticate(using: url, callbackURLScheme: AuthorizationRequest.callbackScheme, preferredBrowserSession: .ephemeral) }
                    catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin { return nil }
                }
            }
        } catch { model.notice = Notice(error) }
    }
}
