import UIKit
import Capacitor

class MainViewController: CAPBridgeViewController {

    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(AuraNativeMediaPlugin())
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        let obsidian = UIColor(red: 9.0 / 255.0, green: 9.0 / 255.0, blue: 11.0 / 255.0, alpha: 1.0)
        view.backgroundColor = obsidian
        webView?.isOpaque = false
        webView?.backgroundColor = obsidian
        webView?.scrollView.backgroundColor = obsidian
        webView?.scrollView.contentInsetAdjustmentBehavior = .never
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        return .lightContent
    }
}
