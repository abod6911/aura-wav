import Foundation
import Capacitor
import MediaPlayer
import AVFoundation
import UIKit

@objc(AuraNativeMediaPlugin)
public class AuraNativeMediaPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AuraNativeMediaPlugin"
    public let jsName = "AuraNativeMedia"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "updatePlaybackState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPlaybackPosition", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopService", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "minimizeApp", returnType: CAPPluginReturnPromise)
    ]

    private let artworkCache = NSCache<NSString, MPMediaItemArtwork>()
    private var currentTitle: String = "AURA.WAV"
    private var currentArtist: String = "AURA.WAV"
    private var currentAlbum: String = "AURA.WAV"
    private var currentArtworkUrl: String = ""
    private var currentArtwork: MPMediaItemArtwork?
    private var currentDuration: Double = 0
    private var currentTime: Double = 0
    private var currentIsPlaying: Bool = false
    private var commandsRegistered: Bool = false

    public override func load() {
        super.load()
        artworkCache.countLimit = 24
        configureAudioSession()
        registerRemoteCommands()
        registerAudioNotifications()
    }

    private func configureAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(
                .playback,
                mode: .default,
                options: [.allowBluetooth, .allowBluetoothA2DP, .allowAirPlay]
            )
            try session.setActive(true)
        } catch {
            print("[AURA.WAV] AVAudioSession configuration error: \(error)")
        }
    }

    private func registerAudioNotifications() {
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleRouteChange(_:)),
            name: AVAudioSession.routeChangeNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleInterruption(_:)),
            name: AVAudioSession.interruptionNotification,
            object: nil
        )
    }

    @objc private func handleRouteChange(_ notification: Notification) {
        guard let userInfo = notification.userInfo,
              let reasonValue = userInfo[AVAudioSessionRouteChangeReasonKey] as? UInt,
              let reason = AVAudioSession.RouteChangeReason(rawValue: reasonValue) else {
            return
        }
        // Automatically pause when AirPods, Bluetooth, or wired headphones disconnect
        if reason == .oldDeviceUnavailable && currentIsPlaying {
            DispatchQueue.main.async {
                self.notifyListeners("mediaAction", data: ["action": "pause"])
            }
        }
    }

    @objc private func handleInterruption(_ notification: Notification) {
        guard let userInfo = notification.userInfo,
              let typeValue = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeValue) else {
            return
        }
        if type == .began {
            DispatchQueue.main.async {
                self.notifyListeners("mediaAction", data: ["action": "pause"])
            }
        } else if type == .ended {
            configureAudioSession()
            if let optionsValue = userInfo[AVAudioSessionInterruptionOptionKey] as? UInt {
                let options = AVAudioSession.InterruptionOptions(rawValue: optionsValue)
                if options.contains(.shouldResume) {
                    DispatchQueue.main.async {
                        self.notifyListeners("mediaAction", data: ["action": "play"])
                    }
                }
            }
        }
    }

    private func registerRemoteCommands() {
        guard !commandsRegistered else { return }
        commandsRegistered = true

        let commandCenter = MPRemoteCommandCenter.shared()

        commandCenter.playCommand.isEnabled = true
        commandCenter.playCommand.addTarget { [weak self] _ in
            self?.configureAudioSession()
            self?.notifyListeners("mediaAction", data: ["action": "play"])
            return .success
        }

        commandCenter.pauseCommand.isEnabled = true
        commandCenter.pauseCommand.addTarget { [weak self] _ in
            self?.notifyListeners("mediaAction", data: ["action": "pause"])
            return .success
        }

        commandCenter.togglePlayPauseCommand.isEnabled = true
        commandCenter.togglePlayPauseCommand.addTarget { [weak self] _ in
            guard let self = self else { return .commandFailed }
            self.notifyListeners("mediaAction", data: ["action": self.currentIsPlaying ? "pause" : "play"])
            return .success
        }

        commandCenter.nextTrackCommand.isEnabled = true
        commandCenter.nextTrackCommand.addTarget { [weak self] _ in
            self?.notifyListeners("mediaAction", data: ["action": "next"])
            return .success
        }

        commandCenter.previousTrackCommand.isEnabled = true
        commandCenter.previousTrackCommand.addTarget { [weak self] _ in
            self?.notifyListeners("mediaAction", data: ["action": "previous"])
            return .success
        }

        commandCenter.changePlaybackPositionCommand.isEnabled = true
        commandCenter.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let posEvent = event as? MPChangePlaybackPositionCommandEvent else {
                return .commandFailed
            }
            self?.notifyListeners("mediaAction", data: [
                "action": "seekto",
                "seekTime": posEvent.positionTime
            ])
            return .success
        }
    }

    private func applyNowPlayingInfo() {
        DispatchQueue.main.async {
            var info: [String: Any] = [
                MPMediaItemPropertyTitle: self.currentTitle,
                MPMediaItemPropertyArtist: self.currentArtist,
                MPMediaItemPropertyAlbumTitle: self.currentAlbum,
                MPMediaItemPropertyPlaybackDuration: max(0, self.currentDuration),
                MPNowPlayingInfoPropertyElapsedPlaybackTime: max(0, self.currentTime),
                MPNowPlayingInfoPropertyPlaybackRate: self.currentIsPlaying ? 1.0 : 0.0,
                MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0
            ]
            if let art = self.currentArtwork {
                info[MPMediaItemPropertyArtwork] = art
            }
            MPNowPlayingInfoCenter.default().nowPlayingInfo = info
            if #available(iOS 13.0, *) {
                MPNowPlayingInfoCenter.default().playbackState = self.currentIsPlaying ? .playing : .paused
            }
        }
    }

    private func loadArtworkAsync(urlString: String) {
        if let cached = artworkCache.object(forKey: urlString as NSString) {
            currentArtwork = cached
            applyNowPlayingInfo()
            return
        }

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            var loadedImage: UIImage?

            if urlString.hasPrefix("https://localhost/") || urlString.hasPrefix("./") || urlString.hasPrefix("/") {
                var rel = urlString
                    .replacingOccurrences(of: "https://localhost/", with: "")
                if rel.hasPrefix("./") { rel.removeFirst(2) }
                if rel.hasPrefix("/") { rel.removeFirst(1) }
                if let decoded = rel.removingPercentEncoding, !decoded.contains("..") {
                    if let assetPath = Bundle.main.path(forResource: decoded, ofType: nil, inDirectory: "public") {
                        loadedImage = UIImage(contentsOfFile: assetPath)
                    }
                }
            } else if urlString.hasPrefix("https://"), let url = URL(string: urlString) {
                if let data = try? Data(contentsOf: url) {
                    loadedImage = UIImage(data: data)
                }
            }

            if loadedImage == nil {
                loadedImage = UIImage(named: "AppIcon")
            }

            guard let image = loadedImage else { return }
            let artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
            self.artworkCache.setObject(artwork, forKey: urlString as NSString)

            if self.currentArtworkUrl == urlString {
                self.currentArtwork = artwork
                self.applyNowPlayingInfo()
            }
        }
    }

    @objc func updatePlaybackState(_ call: CAPPluginCall) {
        currentTitle = call.getString("title") ?? currentTitle
        currentArtist = call.getString("artist") ?? currentArtist
        currentAlbum = call.getString("album") ?? "AURA.WAV"
        currentDuration = call.getDouble("duration") ?? currentDuration
        currentTime = call.getDouble("currentTime") ?? currentTime
        currentIsPlaying = call.getBool("isPlaying") ?? false

        if currentIsPlaying {
            configureAudioSession()
        }

        let artUrl = call.getString("artworkUrl") ?? ""
        let artChanged = artUrl != currentArtworkUrl
        if artChanged {
            currentArtworkUrl = artUrl
            currentArtwork = nil
        }

        applyNowPlayingInfo()

        if artChanged && !artUrl.isEmpty {
            loadArtworkAsync(urlString: artUrl)
        }

        call.resolve()
    }

    @objc func setPlaybackPosition(_ call: CAPPluginCall) {
        currentDuration = call.getDouble("duration") ?? currentDuration
        currentTime = call.getDouble("currentTime") ?? currentTime
        currentIsPlaying = call.getBool("isPlaying") ?? currentIsPlaying
        applyNowPlayingInfo()
        call.resolve()
    }

    @objc func stopService(_ call: CAPPluginCall) {
        currentIsPlaying = false
        DispatchQueue.main.async {
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            if #available(iOS 13.0, *) {
                MPNowPlayingInfoCenter.default().playbackState = .stopped
            }
        }
        call.resolve()
    }

    @objc func minimizeApp(_ call: CAPPluginCall) {
        call.resolve()
    }
}
