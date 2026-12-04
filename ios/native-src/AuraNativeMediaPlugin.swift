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
    private lazy var artworkSession: URLSession = {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 12
        config.waitsForConnectivity = false
        config.requestCachePolicy = .returnCacheDataElseLoad
        return URLSession(configuration: config)
    }()
    private var activeArtworkTask: URLSessionDataTask?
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
        artworkCache.countLimit = 32
        configureAudioSession()
        registerRemoteCommands()
        registerAudioNotifications()
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        activeArtworkTask?.cancel()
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
        if reason == .oldDeviceUnavailable {
            DispatchQueue.main.async { [weak self] in
                guard let self = self, self.currentIsPlaying else { return }
                self.currentIsPlaying = false
                self.applyNowPlayingInfoOnMain()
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
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                self.currentIsPlaying = false
                self.applyNowPlayingInfoOnMain()
                self.notifyListeners("mediaAction", data: ["action": "pause"])
            }
        } else if type == .ended {
            configureAudioSession()
            if let optionsValue = userInfo[AVAudioSessionInterruptionOptionKey] as? UInt {
                let options = AVAudioSession.InterruptionOptions(rawValue: optionsValue)
                if options.contains(.shouldResume) {
                    DispatchQueue.main.async { [weak self] in
                        self?.notifyListeners("mediaAction", data: ["action": "play"])
                    }
                }
            }
        }
    }

    private func registerRemoteCommands() {
        guard !commandsRegistered else { return }
        commandsRegistered = true

        let commandCenter = MPRemoteCommandCenter.shared()

        // Ensure Dynamic Island & Lock Screen always show Previous/Next Track rather than +/-10s skip
        commandCenter.skipForwardCommand.isEnabled = false
        commandCenter.skipBackwardCommand.isEnabled = false

        commandCenter.playCommand.isEnabled = true
        commandCenter.playCommand.addTarget { [weak self] _ in
            guard let self = self else { return .commandFailed }
            self.configureAudioSession()
            DispatchQueue.main.async {
                self.notifyListeners("mediaAction", data: ["action": "play"])
            }
            return .success
        }

        commandCenter.pauseCommand.isEnabled = true
        commandCenter.pauseCommand.addTarget { [weak self] _ in
            guard let self = self else { return .commandFailed }
            DispatchQueue.main.async {
                self.currentIsPlaying = false
                self.applyNowPlayingInfoOnMain()
                self.notifyListeners("mediaAction", data: ["action": "pause"])
            }
            return .success
        }

        commandCenter.togglePlayPauseCommand.isEnabled = true
        commandCenter.togglePlayPauseCommand.addTarget { [weak self] _ in
            guard let self = self else { return .commandFailed }
            DispatchQueue.main.async {
                let nextAction = self.currentIsPlaying ? "pause" : "play"
                if self.currentIsPlaying {
                    self.currentIsPlaying = false
                    self.applyNowPlayingInfoOnMain()
                }
                self.notifyListeners("mediaAction", data: ["action": nextAction])
            }
            return .success
        }

        commandCenter.nextTrackCommand.isEnabled = true
        commandCenter.nextTrackCommand.addTarget { [weak self] _ in
            DispatchQueue.main.async {
                self?.notifyListeners("mediaAction", data: ["action": "next"])
            }
            return .success
        }

        commandCenter.previousTrackCommand.isEnabled = true
        commandCenter.previousTrackCommand.addTarget { [weak self] _ in
            DispatchQueue.main.async {
                self?.notifyListeners("mediaAction", data: ["action": "previous"])
            }
            return .success
        }

        commandCenter.changePlaybackPositionCommand.isEnabled = true
        commandCenter.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let self = self,
                  let posEvent = event as? MPChangePlaybackPositionCommandEvent else {
                return .commandFailed
            }
            let targetPos = max(0, posEvent.positionTime)
            DispatchQueue.main.async {
                self.currentTime = targetPos
                self.applyNowPlayingInfoOnMain()
                self.notifyListeners("mediaAction", data: [
                    "action": "seekto",
                    "seekTime": targetPos
                ])
            }
            return .success
        }
    }

    private func applyNowPlayingInfoOnMain() {
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: currentTitle,
            MPMediaItemPropertyArtist: currentArtist,
            MPMediaItemPropertyAlbumTitle: currentAlbum,
            MPMediaItemPropertyPlaybackDuration: max(0, currentDuration),
            MPNowPlayingInfoPropertyElapsedPlaybackTime: max(0, currentTime),
            MPNowPlayingInfoPropertyPlaybackRate: currentIsPlaying ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0
        ]
        if let art = currentArtwork {
            info[MPMediaItemPropertyArtwork] = art
        }
        let center = MPNowPlayingInfoCenter.default()
        center.nowPlayingInfo = info
        if #available(iOS 13.0, *) {
            center.playbackState = currentIsPlaying ? .playing : .paused
        }
    }

    private func applyDecodedArtwork(_ image: UIImage?, for urlString: String) {
        let resolvedImage = image ?? UIImage(named: "AppIcon")
        guard let finalImage = resolvedImage else { return }
        let artwork = MPMediaItemArtwork(boundsSize: finalImage.size) { _ in finalImage }
        if image != nil {
            artworkCache.setObject(artwork, forKey: urlString as NSString)
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self, self.currentArtworkUrl == urlString else { return }
            self.currentArtwork = artwork
            self.applyNowPlayingInfoOnMain()
        }
    }

    private func resolveLocalBundleAssetPath(for urlString: String) -> String? {
        let prefixes = [
            "https://localhost/",
            "http://localhost/",
            "capacitor://localhost/",
            "aura.wav://localhost/",
            "./",
            "/"
        ]
        var relative: String?
        for prefix in prefixes {
            if urlString.lowercased().hasPrefix(prefix) {
                relative = String(urlString.dropFirst(prefix.count))
                break
            }
        }
        guard var rel = relative else { return nil }
        if let queryIdx = rel.firstIndex(of: "?") {
            rel = String(rel[..<queryIdx])
        }
        guard let decoded = rel.removingPercentEncoding,
              !decoded.isEmpty,
              !decoded.contains("..") else {
            return nil
        }
        return Bundle.main.path(forResource: decoded, ofType: nil, inDirectory: "public")
    }

    private func loadArtworkAsyncOnMain(urlString: String) {
        activeArtworkTask?.cancel()
        activeArtworkTask = nil

        if let cached = artworkCache.object(forKey: urlString as NSString) {
            currentArtwork = cached
            applyNowPlayingInfoOnMain()
            return
        }

        // 1. Embedded data:image/...;base64,... URLs decoded off the main thread
        if urlString.hasPrefix("data:image/") {
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self = self else { return }
                var decodedImage: UIImage?
                if let commaIdx = urlString.firstIndex(of: ",") {
                    let base64Part = String(urlString[urlString.index(after: commaIdx)...])
                    if let data = Data(base64Encoded: base64Part, options: .ignoreUnknownCharacters) {
                        decodedImage = UIImage(data: data)
                    }
                }
                self.applyDecodedArtwork(decodedImage, for: urlString)
            }
            return
        }

        // 2. Bundled Capacitor web assets decoded off the main thread
        if let localPath = resolveLocalBundleAssetPath(for: urlString) {
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self = self else { return }
                let loaded = UIImage(contentsOfFile: localPath)
                self.applyDecodedArtwork(loaded, for: urlString)
            }
            return
        }

        // 3. Remote HTTPS/HTTP URLs fetched asynchronously with bounded timeout via URLSession
        if (urlString.hasPrefix("https://") || urlString.hasPrefix("http://")),
           let url = URL(string: urlString) {
            let task = artworkSession.dataTask(with: url) { [weak self] data, response, error in
                guard let self = self else { return }
                if let nsErr = error as NSError?, nsErr.code == NSURLErrorCancelled {
                    return
                }
                var loaded: UIImage?
                if let http = response as? HTTPURLResponse,
                   (200...299).contains(http.statusCode),
                   let imgData = data {
                    loaded = UIImage(data: imgData)
                }
                self.applyDecodedArtwork(loaded, for: urlString)
            }
            activeArtworkTask = task
            task.resume()
            return
        }

        // 4. Fallback to bundled AppIcon off the main thread
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.applyDecodedArtwork(nil, for: urlString)
        }
    }

    @objc func updatePlaybackState(_ call: CAPPluginCall) {
        let title = call.getString("title")
        let artist = call.getString("artist")
        let album = call.getString("album")
        let duration = call.getDouble("duration")
        let currentTime = call.getDouble("currentTime")
        let isPlaying = call.getBool("isPlaying") ?? false
        let artUrl = call.getString("artworkUrl") ?? ""

        if isPlaying {
            configureAudioSession()
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if let title = title, !title.isEmpty { self.currentTitle = title }
            if let artist = artist, !artist.isEmpty { self.currentArtist = artist }
            if let album = album, !album.isEmpty {
                self.currentAlbum = album
            } else {
                self.currentAlbum = "AURA.WAV"
            }
            if let duration = duration, duration > 0 {
                self.currentDuration = duration
            }
            if let currentTime = currentTime, currentTime >= 0 {
                self.currentTime = currentTime
            }
            self.currentIsPlaying = isPlaying

            let artChanged = artUrl != self.currentArtworkUrl
            if artChanged {
                self.currentArtworkUrl = artUrl
                if artUrl.isEmpty {
                    self.activeArtworkTask?.cancel()
                    self.activeArtworkTask = nil
                    self.currentArtwork = nil
                } else if let cached = self.artworkCache.object(forKey: artUrl as NSString) {
                    // Immediate cached swap prevents Dynamic Island / Lock Screen cover flicker
                    self.currentArtwork = cached
                } else {
                    self.currentArtwork = nil
                }
            }

            self.applyNowPlayingInfoOnMain()

            if artChanged && !artUrl.isEmpty && self.currentArtwork == nil {
                self.loadArtworkAsyncOnMain(urlString: artUrl)
            }
        }

        call.resolve()
    }

    @objc func setPlaybackPosition(_ call: CAPPluginCall) {
        let duration = call.getDouble("duration")
        let currentTime = call.getDouble("currentTime")
        let isPlaying = call.getBool("isPlaying")

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if let duration = duration, duration > 0 {
                self.currentDuration = duration
            }
            if let currentTime = currentTime, currentTime >= 0 {
                self.currentTime = currentTime
            }
            if let isPlaying = isPlaying {
                self.currentIsPlaying = isPlaying
            }
            self.applyNowPlayingInfoOnMain()
        }

        call.resolve()
    }

    @objc func stopService(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.currentIsPlaying = false
            self.activeArtworkTask?.cancel()
            self.activeArtworkTask = nil
            let center = MPNowPlayingInfoCenter.default()
            center.nowPlayingInfo = nil
            if #available(iOS 13.0, *) {
                center.playbackState = .stopped
            }
        }
        call.resolve()
    }

    @objc func minimizeApp(_ call: CAPPluginCall) {
        call.resolve()
    }
}
