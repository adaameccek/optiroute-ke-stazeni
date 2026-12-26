"""Vyrobí malý vymyšlený jízdní řád pro testy, a to stejným skriptem jako naostro.

    py tests/fixtures/make_fixture.py

Výstup (tests/fixtures/mini-tt.json, mini-meta.json) je v gitu; znovu se pouští
jen po změně formátu v data-pipeline/build.py.
"""
import datetime as dt
import glob
import json
import os
import shutil
import sys
import tempfile
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "data-pipeline"))
sys.dont_write_bytecode = True

import build  # noqa: E402

STOPS = [
    # id, název, lat, lon, nástupiště, uzel
    ("U1Z1P", "Alfa", 50.0800, 14.4000, "A", 1),
    ("U2Z1P", "Beta", 50.0800, 14.4100, "A", 2),
    ("U3Z1P", "Gama", 50.0800, 14.4200, "A", 3),
    ("U3Z2P", "Gama", 50.0803, 14.4202, "B", 3),
    ("U4Z1P", "Delta", 50.0800, 14.4300, "A", 4),
    ("U5Z1P", "Epsilon", 50.0900, 14.4205, "A", 5),
    ("U6Z1P", "Zeta,nádraží", 50.1000, 14.4200, "A", 6),
]

ROUTES = [
    # id, číslo, typ, noční
    ("L1", "1", "0", "0"),
    ("L2", "2", "0", "0"),
    ("L100", "100", "3", "0"),
    ("L91", "91", "0", "1"),
]


def hms(sec):
    return f"{sec // 3600:02d}:{sec // 60 % 60:02d}:{sec % 60:02d}"


def csv_text(header, rows):
    return "\n".join([",".join(header)] + [",".join(f'"{v}"' for v in row) for row in rows]) + "\n"


def feed(path):
    trips, times = [], []

    def add(route, service, headsign, stops, start, step, pickup=None):
        tid = f"{route}-{service}-{len(trips)}"
        trips.append((tid, route, service, headsign, "", "S1" if route == "L1" else "", "1"))
        for n, stop in enumerate(stops):
            t = hms(start + n * step)
            times.append((tid, n + 1, stop, t, t, (pickup or {}).get(stop, "0"), "0", n * 1000))

    # Tramvaj 1: v týdnu po 10 minutách, o víkendu po 20; Beta je na znamení.
    for service, every in (("W", 600), ("E", 1200)):
        for start in range(6 * 3600, 22 * 3600 + 1, every):
            add("L1", service, "Delta", ["U1Z1P", "U2Z1P", "U3Z1P", "U4Z1P"], start, 180, {"U2Z1P": "3"})
    # Tramvaj 2 z druhého nástupiště Gamy.
    for start in range(6 * 3600 + 300, 22 * 3600 + 1, 600):
        add("L2", "D", "Zeta", ["U3Z2P", "U5Z1P", "U6Z1P"], start, 240)
    # Přímý, ale pomalý autobus jednou za hodinu.
    for start in range(6 * 3600 + 1800, 22 * 3600, 3600):
        add("L100", "D", "Zeta", ["U1Z1P", "U6Z1P"], start, 2400)
    # Noční po půlnoci (GTFS časy přes 24 h).
    for start in (24 * 3600 + 1800, 25 * 3600 + 1800, 26 * 3600 + 1800):
        add("L91", "D", "Delta", ["U1Z1P", "U4Z1P"], start, 600)

    week = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    services = [("W", [1, 1, 1, 1, 1, 0, 0]), ("E", [0, 0, 0, 0, 0, 1, 1]), ("D", [1] * 7)]
    files = {
        "feed_info.txt": csv_text(["feed_start_date", "feed_end_date"], [("20260301", "20260410")]),
        "calendar.txt": csv_text(["service_id", *week, "start_date", "end_date"],
                                 [(s, *days, "20260301", "20260410") for s, days in services]),
        # Velký pátek: všední tramvaj nejede, jede víkendová.
        "calendar_dates.txt": csv_text(["service_id", "date", "exception_type"],
                                       [("W", "20260403", "2"), ("E", "20260403", "1")]),
        "routes.txt": csv_text(["route_id", "route_short_name", "route_type", "route_color", "route_text_color",
                                "is_night", "is_regional", "is_substitute_transport"],
                               [(r, n, t, "7A0603", "FFFFFF", night, "0", "0") for r, n, t, night in ROUTES]),
        "stops.txt": csv_text(["stop_id", "stop_name", "stop_lat", "stop_lon", "platform_code", "zone_id",
                               "wheelchair_boarding", "asw_node_id", "location_type", "parent_station"],
                              [(i, n, la, lo, pl, "P", "1", node, "0", "") for i, n, la, lo, pl, node in STOPS]),
        "trips.txt": csv_text(["trip_id", "route_id", "service_id", "trip_headsign", "trip_short_name", "shape_id",
                               "wheelchair_accessible"], trips),
        "stop_times.txt": csv_text(["trip_id", "stop_sequence", "stop_id", "arrival_time", "departure_time",
                                    "pickup_type", "drop_off_type", "shape_dist_traveled"], times),
        "shapes.txt": csv_text(["shape_id", "shape_pt_sequence", "shape_pt_lat", "shape_pt_lon", "shape_dist_traveled"],
                               [("S1", n, 50.0800, 14.4000 + n * 0.005, n * 500) for n in range(7)]),
        "fare_attributes.txt": csv_text(["fare_id", "price", "transfer_duration"],
                                        [("T30_a", "39", "1800"), ("T90_a", "50", "5400")]),
    }
    with zipfile.ZipFile(path, "w") as z:
        for name, text in files.items():
            z.writestr(name, text)


def main():
    with tempfile.TemporaryDirectory() as tmp:
        zip_path = os.path.join(tmp, "mini.zip")
        feed(zip_path)
        out = os.path.join(tmp, "out")
        # Pátek před změnou času (29. 3. 2026).
        build.build(zip_path, out, None, "test", dt.date(2026, 3, 27), sanity=False)
        shutil.copy(glob.glob(os.path.join(out, "tt-*.json"))[0], os.path.join(HERE, "mini-tt.json"))
        with open(os.path.join(out, "meta.json"), encoding="utf-8") as f:
            meta = json.load(f)
        with open(os.path.join(HERE, "mini-meta.json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump(meta, f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
