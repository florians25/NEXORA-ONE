@preconcurrency import CoreLocation
@preconcurrency import MapKit
import NexoraCore
import SwiftUI

struct MapPoint: Hashable, Sendable {
    let latitude: Double, longitude: Double
    init(_ c: CLLocationCoordinate2D) { (latitude, longitude) = (c.latitude, c.longitude) }
    var coordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: latitude, longitude: longitude) }
}

/// Route des Tages aus den Anschriften der Einsätze. Adressen und Strecken beantwortet der Kartendienst von Apple;
/// dorthin gehen die Anschrift und, nur mit Erlaubnis, der Standort. Ohne Antwort bleibt alles leer, geschätzt wird nichts.
@MainActor @Observable final class DayRoute {
    struct Stop: Hashable, Sendable { let id: ObjectID; let address: String }
    /// Fahrt zu einem Halt
    struct Leg: Hashable, Sendable { let meters: Double, seconds: Double; let line: [MapPoint] }
    private struct Way: Hashable { let from: MapPoint, to: MapPoint }

    private(set) var stops: [Stop] = []
    private(set) var places: [ObjectID: MapPoint] = [:]
    private(set) var legs: [ObjectID: Leg] = [:]
    private(set) var here: MapPoint?
    @ObservationIgnored private let manager = CLLocationManager()
    /// Gilt, solange die App läuft; nichts davon wird gespeichert
    private static var known: [String: MapPoint] = [:], ways: [Way: Leg] = [:]

    /// Alle Halte gefunden und alle Strecken dazwischen berechnet
    var isComplete: Bool { !stops.isEmpty && stops.allSatisfy { places[$0.id] != nil } && stops.dropFirst().allSatisfy { legs[$0.id] != nil } }
    /// Summe der Strecken; mit Standort zählt die Anfahrt mit
    var kilometers: Int? {
        guard isComplete, !legs.isEmpty, here == nil || legs[stops[0].id] != nil else { return nil }
        return Int((legs.values.reduce(0) { $0 + $1.meters } / 1000).rounded())
    }
    /// Fahrzeit vom Standort zum ersten Halt
    var minutesToFirst: Int? { here == nil ? nil : stops.first.flatMap { legs[$0.id] }.map { max(1, Int(($0.seconds / 60).rounded())) } }
    var line: [[MapPoint]] { stops.compactMap { legs[$0.id]?.line } }

    func load(_ new: [Stop]) async {
        if new != stops {
            // Schon bekannte Halte stehen sofort wieder da, damit die Seite nicht springt
            let found = new.compactMap { stop in Self.known[stop.address].map { (stop.id, $0) } }
            (stops, places, legs) = (new, Dictionary(found) { first, _ in first }, [:])
        }
        guard !new.isEmpty else { return }
        if here == nil, [.authorizedWhenInUse, .authorizedAlways].contains(manager.authorizationStatus), let known = manager.location { here = MapPoint(known.coordinate) }
        for stop in new where places[stop.id] == nil {
            let key = stop.address
            if Self.known[key] == nil { Self.known[key] = await Self.find(key) }
            guard !Task.isCancelled, stops == new else { return }
            if let place = Self.known[key] { places[stop.id] = place }
        }
        var previous = here
        for stop in new {
            guard let place = places[stop.id] else { previous = nil; continue }
            if let previous {
                let way = Way(from: previous, to: place)
                if previous == place { legs[stop.id] = Leg(meters: 0, seconds: 0, line: []) }
                else {
                    if Self.ways[way] == nil { Self.ways[way] = await Self.drive(previous, place) }
                    guard !Task.isCancelled, stops == new else { return }
                    legs[stop.id] = Self.ways[way]
                }
            }
            previous = place
        }
    }

    /// Fragt beim ersten Mal nach der Erlaubnis und nimmt dann den Standort als Beginn der Route. false, wenn sie fehlt.
    func locate() async -> Bool {
        if manager.authorizationStatus == .notDetermined { manager.requestWhenInUseAuthorization() }
        do {
            for try await update in CLLocationUpdate.liveUpdates() {
                if update.authorizationDenied { return false }
                guard let place = update.location else { continue }
                here = MapPoint(place.coordinate)
                legs = [:]
                await load(stops)
                return true
            }
        } catch { return false }
        return true
    }

    /// Nur Treffer mit Straße und gleicher Postleitzahl: Ein Punkt irgendwo in der Stadt wäre schlechter als keiner.
    private nonisolated static func find(_ address: String) async -> MapPoint? {
        guard let marks = try? await CLGeocoder().geocodeAddressString(address), let mark = marks.first, mark.thoroughfare != nil, let place = mark.location else { return nil }
        if let code = mark.postalCode, !address.contains(code) { return nil }
        return MapPoint(place.coordinate)
    }
    private nonisolated static func drive(_ from: MapPoint, _ to: MapPoint) async -> Leg? {
        let request = MKDirections.Request()
        request.source = MKMapItem(placemark: MKPlacemark(coordinate: from.coordinate))
        request.destination = MKMapItem(placemark: MKPlacemark(coordinate: to.coordinate))
        request.transportType = .automobile
        guard let route = try? await MKDirections(request: request).calculate().routes.first else { return nil }
        var line = [CLLocationCoordinate2D](repeating: CLLocationCoordinate2D(), count: route.polyline.pointCount)
        route.polyline.getCoordinates(&line, range: NSRange(location: 0, length: line.count))
        return Leg(meters: route.distance, seconds: route.expectedTravelTime, line: line.map { MapPoint($0) })
    }
}

/// Karte mit der Route und nummerierten Halten. Sie antwortet nicht auf Berührung, damit die Seite darüber blättert.
struct RouteMap: View {
    @State private var camera = MapCameraPosition.automatic
    let route: DayRoute
    /// Ausschnitt um den Standort statt um die ganze Route
    let showsHere: Bool
    /// Was Kopf und Karte am Rand verdecken
    let covered: EdgeInsets

    var body: some View {
        let stops = route.stops.enumerated().compactMap { index, stop in route.places[stop.id].map { (id: stop.id, number: index + 1, place: $0) } }
        Map(position: $camera, interactionModes: []) {
            ForEach(Array(route.line.enumerated()), id: \.offset) { _, line in
                MapPolyline(coordinates: line.map(\.coordinate)).stroke(.white, style: StrokeStyle(lineWidth: 11, lineCap: .round, lineJoin: .round))
            }
            ForEach(Array(route.line.enumerated()), id: \.offset) { _, line in
                MapPolyline(coordinates: line.map(\.coordinate)).stroke(Theme.pin, style: StrokeStyle(lineWidth: 6.5, lineCap: .round, lineJoin: .round))
            }
            if let here = route.here { Annotation("", coordinate: here.coordinate) { Circle().fill(Theme.pin).stroke(.white, lineWidth: 4).frame(width: 18, height: 18).shadow(color: .black.opacity(0.3), radius: 4, y: 2) } }
            // Der nächste Halt liegt oben
            ForEach(stops.reversed(), id: \.id) { stop in
                Annotation("", coordinate: stop.place.coordinate) {
                    Text("\(stop.number)").font(.nx(fixed: 15, .bold)).monospacedDigit().foregroundStyle(.white).frame(width: 31, height: 31)
                        .background { Circle().fill(stop.number == 1 ? Theme.pin : Theme.board).stroke(.white, lineWidth: 3) }.shadow(color: .black.opacity(0.3), radius: 4, y: 3)
                }
            }
        }
        .mapStyle(.standard(elevation: .flat, emphasis: .muted, pointsOfInterest: .excludingAll))
        .mapControlVisibility(.hidden)
        .safeAreaPadding(covered)
        .allowsHitTesting(false)
        .onChange(of: Frame(points: points, showsHere: showsHere), initial: true) { _, new in withAnimation { camera = .rect(new.rect) } }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L("map.label", stops.count))
        .accessibilityAddTraits(.isImage)
    }

    private var points: [MapPoint] {
        var all: [MapPoint] = []
        if let here = route.here { all.append(here) }
        if !showsHere || all.isEmpty {
            for stop in route.stops { if let place = route.places[stop.id] { all.append(place) } }
            for line in route.line { all += line }
        }
        return all
    }
    private struct Frame: Equatable {
        let points: [MapPoint], showsHere: Bool
        /// Umschließt alle Punkte, mindestens etwa 1,5 Kilometer
        var rect: MKMapRect {
            let box = points.reduce(MKMapRect.null) { $0.union(MKMapRect(origin: MKMapPoint($1.coordinate), size: MKMapSize(width: 0, height: 0))) }
            guard let first = points.first else { return .world }
            let least = 1500 * MKMapPointsPerMeterAtLatitude(first.latitude)
            return box.insetBy(dx: -max(box.width * 0.06, (least - box.width) / 2, 0), dy: -max(box.height * 0.06, (least - box.height) / 2, 0))
        }
    }
}
