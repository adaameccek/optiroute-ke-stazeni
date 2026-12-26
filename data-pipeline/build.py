#!/usr/bin/env python3
"""
Překlad jízdních řádů PID (GTFS) do malého souboru, který appka OptiRoute umí
hned načíst. Jen standardní knihovna, běží na serveru každý den bez instalace.

Použití:
    python3 build.py --out DIR [--zip PID_GTFS.zip] [--water water.json]

Bez --zip si feed sám stáhne (a pamatuje si Last-Modified, ať nestahuje zbytečně).
Do DIR vydá:
    meta.json                  vždy čerstvé, odkazuje na verzované soubory
    tt-<verze>.json(.gz)       zastávky, linky, spoje, přestupy
    shapes-<verze>/<r>.json    tvar tratí po linkách (stahuje se jen když je potřeba)
    metro-<verze>.json(.gz)    nástupiště metra: který vůz ke kterému výstupu
Když data nedávají smysl (chybí metro, skoro žádné spoje), nic nepřepíše a skončí
chybou, takže appka dál vydává poslední dobrá data.
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import email.utils
import gzip
import hashlib
import io
import json
import math
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.request
import zipfile
from collections import Counter, defaultdict
from zoneinfo import ZoneInfo

FEED_URL = "https://data.pid.cz/PID_GTFS.zip"
TZ = ZoneInfo("Europe/Prague")
FORMAT = 2
MAX_DAYS_AHEAD = 16  # feed PID drží zhruba 14 dní dopředu
KEEP_VERSIONS = 3
USER_AGENT = "OptiRoute-data-builder/2 (+https://github.com/adaameccek/optiroute-ke-stazeni)"

FLAG_NO_BOARD = 1
FLAG_NO_ALIGHT = 2
FLAG_REQUEST = 4
FLAG_PHONE = 8


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


# --------------------------------------------------------------------------- #
# Stažení feedu
# --------------------------------------------------------------------------- #

def download_feed(cache_dir: str, url: str = FEED_URL, name: str = "PID_GTFS.zip") -> tuple[str, str]:
    """Vrátí (cesta k zipu, Last-Modified). Nestahuje, když se nic nezměnilo."""
    os.makedirs(cache_dir, exist_ok=True)
    path = os.path.join(cache_dir, name)
    state_path = os.path.join(cache_dir, "feed-state.json" if name == "PID_GTFS.zip" else f"{name}.state.json")
    state = {}
    if os.path.exists(state_path):
        with open(state_path, encoding="utf-8") as f:
            state = json.load(f)
    headers = {"User-Agent": USER_AGENT}
    if os.path.exists(path) and state.get("lastModified"):
        headers["If-Modified-Since"] = state["lastModified"]
    last_error: Exception | None = None
    for attempt in range(1, 5):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=120) as res:
                tmp = path + ".part"
                with open(tmp, "wb") as out:
                    shutil.copyfileobj(res, out, 1024 * 256)
                expected = res.headers.get("Content-Length")
                if expected and os.path.getsize(tmp) != int(expected):
                    raise OSError(f"neúplné stažení ({os.path.getsize(tmp)} z {expected} B)")
                os.replace(tmp, path)
                lm = res.headers.get("Last-Modified") or email.utils.formatdate(usegmt=True)
                with open(state_path, "w", encoding="utf-8") as f:
                    json.dump({"lastModified": lm, "downloaded": dt.datetime.now(TZ).isoformat()}, f)
                log(f"feed stažen: {os.path.getsize(path) / 1e6:.1f} MB, {lm}")
                return path, lm
        except urllib.error.HTTPError as e:
            if e.code == 304:
                log(f"feed beze změny ({state.get('lastModified')})")
                return path, state["lastModified"]
            last_error = e
        except (urllib.error.URLError, OSError, TimeoutError) as e:
            last_error = e
        log(f"pokus {attempt} selhal: {last_error}")
        time.sleep(15 * attempt)
    raise SystemExit(f"Feed se nepodařilo stáhnout: {last_error}")


# --------------------------------------------------------------------------- #
# Pomocné funkce
# --------------------------------------------------------------------------- #

def rows(z: zipfile.ZipFile, name: str):
    """Řádky CSV jako slovníky; chybějící soubor = prázdný zdroj."""
    if name not in z.namelist():
        return
    with z.open(name) as f:
        yield from csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig", newline=""))


def table(z: zipfile.ZipFile, name: str, columns: tuple[str, ...]):
    """Rychlé čtení velkých souborů: vrací n-tice jen s vybranými sloupci."""
    if name not in z.namelist():
        return
    with z.open(name) as f:
        reader = csv.reader(io.TextIOWrapper(f, encoding="utf-8-sig", newline=""))
        header = next(reader)
        at = [header.index(c) if c in header else -1 for c in columns]
        for row in reader:
            yield tuple(row[i] if i >= 0 else "" for i in at)


def secs(s: str) -> int | None:
    """'25:01:30' -> sekundy od začátku provozního dne; None pro prázdné."""
    if not s:
        return None
    h, m, sec = s.split(":")
    return int(h) * 3600 + int(m) * 60 + int(sec)


def haversine_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    lat1, lon1 = math.radians(a[0]), math.radians(a[1])
    lat2, lon2 = math.radians(b[0]), math.radians(b[1])
    d = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 6371000 * 2 * math.asin(math.sqrt(d))


WATER_CELL = 0.005


def water_crossed(a, b, banks) -> bool:
    """Protíná úsečka a-b lichý počet hran břehu (tedy končí na druhé straně vody)?"""
    ax, ay, bx, by = a[1], a[0], b[1], b[0]
    minx, maxx = min(ax, bx), max(ax, bx)
    miny, maxy = min(ay, by), max(ay, by)
    seen = set()
    count = 0
    for cy in range(int(miny / WATER_CELL), int(maxy / WATER_CELL) + 1):
        for cx in range(int(minx / WATER_CELL), int(maxx / WATER_CELL) + 1):
            for seg in banks.get((cy, cx), ()):
                if seg in seen:
                    continue
                seen.add(seg)
                (py, px), (qy, qx) = seg
                den = (bx - ax) * (qy - py) - (by - ay) * (qx - px)
                if den == 0:
                    continue
                t = ((px - ax) * (qy - py) - (py - ay) * (qx - px)) / den
                u = ((px - ax) * (by - ay) - (py - ay) * (bx - ax)) / den
                if 0 <= t <= 1 and 0 <= u < 1:
                    count += 1
    return count % 2 == 1


def load_water(path: str | None):
    """Hrany břehů rozházené do mřížky, ať se neprochází celá řeka pro každou dvojici."""
    grid: dict[tuple[int, int], list] = defaultdict(list)
    if not path or not os.path.exists(path):
        return grid
    with open(path, encoding="utf-8") as f:
        raw = json.load(f)
    for line in raw.get("hladina", []):
        for p, q in zip(line, line[1:]):
            seg = ((p[0], p[1]), (q[0], q[1]))
            for cy in range(int(min(p[0], q[0]) / WATER_CELL), int(max(p[0], q[0]) / WATER_CELL) + 1):
                for cx in range(int(min(p[1], q[1]) / WATER_CELL), int(max(p[1], q[1]) / WATER_CELL) + 1):
                    grid[(cy, cx)].append(seg)
    return grid


def encode_polyline(points) -> str:
    """Google polyline (přesnost 1e-5)."""
    out = []
    prev_lat = prev_lon = 0
    for lat, lon in points:
        ilat, ilon = round(lat * 1e5), round(lon * 1e5)
        for v in (ilat - prev_lat, ilon - prev_lon):
            v = ~(v << 1) if v < 0 else v << 1
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        prev_lat, prev_lon = ilat, ilon
    return "".join(out)


def simplify(points, tolerance_m: float):
    """Zjednodušení jedním průchodem (Reumann-Witkam); vrací indexy ponechaných bodů.

    Bod se ponechá, když další body vybočí z pruhu daného posledním ponechaným
    bodem a jeho prvním následníkem. Na mapě to od Douglas-Peuckera nepoznáte
    a je to řádově rychlejší, což na 2,5 milionu bodů rozhoduje.
    """
    n = len(points)
    if n <= 2:
        return list(range(n))
    lat0 = math.radians(points[0][0])
    kx, ky = 111320 * math.cos(lat0), 110574
    xy = [(p[1] * kx, p[0] * ky) for p in points]
    keep = [0]
    anchor, direction = xy[0], None
    for i in range(1, n - 1):
        x, y = xy[i]
        dx, dy = x - anchor[0], y - anchor[1]
        if direction is None:
            length = math.hypot(dx, dy)
            if length > 1:
                direction = (dx / length, dy / length)
            continue
        off = abs(dx * direction[1] - dy * direction[0])
        back = dx * direction[0] + dy * direction[1] < 0
        if off > tolerance_m or back:
            keep.append(i - 1)
            anchor, direction = xy[i - 1], None
            dx, dy = x - anchor[0], y - anchor[1]
            length = math.hypot(dx, dy)
            if length > 1:
                direction = (dx / length, dy / length)
    keep.append(n - 1)
    return keep


def write_json(path: str, data) -> int:
    """Zapíše JSON i jeho gzip (server ho vydává předkomprimovaný)."""
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with open(path, "wb") as f:
        f.write(payload)
    with open(path + ".gz", "wb") as f:
        with gzip.GzipFile(filename="", mode="wb", fileobj=f, compresslevel=9, mtime=0) as gz:
            gz.write(payload)
    return len(payload)


# --------------------------------------------------------------------------- #
# Kalendář
# --------------------------------------------------------------------------- #

def service_masks(z, days: list[dt.date]) -> dict[str, int]:
    """service_id -> bitmaska dní z okna, kdy služba jede."""
    keys = [d.strftime("%Y%m%d") for d in days]
    index = {k: i for i, k in enumerate(keys)}
    weekday = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    masks: dict[str, int] = defaultdict(int)
    for r in rows(z, "calendar.txt"):
        for i, d in enumerate(days):
            if r["start_date"] <= keys[i] <= r["end_date"] and r[weekday[d.weekday()]] == "1":
                masks[r["service_id"]] |= 1 << i
    for r in rows(z, "calendar_dates.txt"):
        i = index.get(r["date"])
        if i is None:
            continue
        if r["exception_type"] == "1":
            masks[r["service_id"]] |= 1 << i
        elif r["exception_type"] == "2":
            masks[r["service_id"]] &= ~(1 << i)
    return dict(masks)


# --------------------------------------------------------------------------- #
# Hlavní překlad
# --------------------------------------------------------------------------- #

def tidy(name):
    """PID píše „Kutná Hora,hlavní nádraží“ bez mezery; na obrazovce ji chceme."""
    return re.sub(r",(?=[^\s\d])", ", ", name or "")


def read_trips(z, masks):
    trips = {}
    for r in rows(z, "trips.txt"):
        mask = masks.get(r["service_id"], 0)
        if not mask:
            continue
        trips[r["trip_id"]] = (
            r["route_id"],
            mask,
            tidy(r.get("trip_headsign", "")),
            r.get("trip_short_name", "") or "",
            r.get("shape_id", "") or "",
            r.get("wheelchair_accessible", "") or "0",
        )
    return trips


def read_stop_times(z, trips):
    """trip_id -> seznam (pořadí, stop_id, příjezd, odjezd, příznaky, shape_dist). Čte po řádcích."""
    by_trip: dict[str, list] = defaultdict(list)
    cols = ("trip_id", "stop_sequence", "stop_id", "arrival_time", "departure_time",
            "pickup_type", "drop_off_type", "shape_dist_traveled")
    for tid, seq, stop, arr, dep, pickup, drop, dist in table(z, "stop_times.txt", cols):
        if tid not in trips:
            continue
        flags = 0
        if pickup == "1":
            flags |= FLAG_NO_BOARD
        if drop == "1":
            flags |= FLAG_NO_ALIGHT
        if pickup == "3" or drop == "3":
            flags |= FLAG_REQUEST
        if pickup == "2" or drop == "2":
            flags |= FLAG_PHONE
        by_trip[tid].append((int(seq), sys.intern(stop), secs(arr), secs(dep), flags,
                             float(dist) if dist else 0.0))
    return by_trip


# --------------------------------------------------------------------------- #
# Další sítě přilité k PID
# --------------------------------------------------------------------------- #

# Vlaky po celé republice z CIS jízdních řádů (CC0, sestavuje projekt Oběhy).
TRAINS_URL = "https://motis.obehy.cz/get-feeds/cz-czptt-gtfs.zip"
# Městská a trolejbusová doprava v Pardubicích z celostátních jízdních řádů (CC BY 4.0, Oběhy).
CITY_URL = "https://motis.obehy.cz/get-feeds/cz-jdf-filtered-gtfs.zip"
CITY_AGENCY = "jdf:agency:63217066:1"
# Linku 21 dopravce zrušil, ač ji zdroj ještě vede; 902 a 906 veřejnosti neslouží.
CITY_SKIP = {"21", "902", "906"}
# Dopravci, u kterých se jméno ukazuje u vlaku (kvůli jízdence a volným místům).
OPERATORS = ("RegioJet", "Leo Express", "ARRIVA", "GW Train")


def train_number(short: str) -> str:
    """„rj 1009“ i „R 1094“ -> „1009“, „1094“."""
    found = re.findall(r"\d+", short or "")
    return found[-1] if found else ""


def nearby_stop(grid, lat: float, lon: float, max_m: float):
    cell = (int(lat / 0.005), int(lon / 0.005))
    best = None
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            for s in grid.get((cell[0] + dy, cell[1] + dx), ()):
                d = haversine_m((lat, lon), (s[0], s[1]))
                if d <= max_m and (best is None or d < best[0]):
                    best = (d, s[2])
    return best[1] if best else None


def add_trains(z, days, trips, by_trip, routes_raw, stops_by_id) -> int:
    """Vlaky z celé republiky nahradí vlaky PID (ty končí na hranici Středních Čech).

    Linkové číslo PID (S7, R10…) a pásma se převezmou, kde jde o stejný vlak."""
    masks = service_masks(z, days)
    routes = {r["route_id"]: r for r in rows(z, "routes.txt")}
    agencies = {r.get("agency_id", ""): r.get("agency_name", "") for r in rows(z, "agency.txt")}
    incoming = {r["trip_id"]: r for r in rows(z, "trips.txt") if masks.get(r["service_id"], 0)}
    cols = ("trip_id", "stop_sequence", "stop_id", "arrival_time", "departure_time", "pickup_type", "drop_off_type")
    times: dict[str, list] = defaultdict(list)
    for tid, seq, stop, arr, dep, pickup, drop in table(z, "stop_times.txt", cols):
        if tid not in incoming:
            continue
        flags = (FLAG_NO_BOARD if pickup == "1" else 0) | (FLAG_NO_ALIGHT if drop == "1" else 0) | (
            FLAG_REQUEST if "3" in (pickup, drop) else 0)
        times[tid].append((int(seq), stop, secs(arr), secs(dep), flags, 0.0))
    stops = {r["stop_id"]: r for r in rows(z, "stops.txt")}
    # Zastávkou je celá stanice; nástupiště se pamatuje u každého zastavení zvlášť,
    # jinak by každá změna nástupiště znamenala samostatnou trasu.
    for list_ in times.values():
        for n, x in enumerate(list_):
            s = stops[x[1]]
            parent = s.get("parent_station") or x[1]
            list_[n] = (x[0], sys.intern("vl:" + parent), x[2], x[3], x[4], 0.0, sys.intern(s.get("platform_code", "")))
    czech = {tid for tid, list_ in times.items() if any(x[1].startswith("vl:czptt:stop:CZ:") for x in list_)}
    numbers = {train_number(incoming[tid].get("trip_short_name", "")) for tid in czech} - {""}

    # Vlaky PID: jméno linky podle čísla vlaku a zastávky kvůli pásmům a přestupům.
    rail = {rid for rid, r in routes_raw.items() if r["route_type"] == "2"}
    pid_line: dict[str, dict] = {}
    for tid, t in trips.items():
        if t[0] in rail:
            pid_line.setdefault(train_number(t[3]), routes_raw[t[0]])
    grid: dict[tuple, list] = defaultdict(list)
    for tid, list_ in by_trip.items():
        if tid not in trips or trips[tid][0] not in rail:
            continue
        for x in list_:
            s = stops_by_id[x[1]]
            lat, lon = float(s["stop_lat"]), float(s["stop_lon"])
            grid[(int(lat / 0.005), int(lon / 0.005))].append((lat, lon, s))
    for tid in [t for t, v in trips.items() if v[0] in rail and train_number(v[3]) in numbers]:
        del trips[tid]
        by_trip.pop(tid, None)

    used = {x[1] for tid in czech for x in times[tid]}
    for number, sid in enumerate(sorted(used)):
        s = stops[sid[3:]]
        lat, lon = float(s["stop_lat"]), float(s["stop_lon"])
        pid = nearby_stop(grid, lat, lon, 350)
        node = (pid or {}).get("asw_node_id") or str(20_000_000 + number)
        stops_by_id[sid] = {"stop_name": s["stop_name"], "stop_lat": s["stop_lat"], "stop_lon": s["stop_lon"],
                            "platform_code": "", "zone_id": (pid or {}).get("zone_id", ""),
                            "wheelchair_boarding": s.get("wheelchair_boarding", ""), "asw_node_id": node}

    for tid in czech:
        t = incoming[tid]
        route = routes[t["route_id"]]
        short = t.get("trip_short_name", "") or route.get("route_short_name", "")
        known = pid_line.get(train_number(short))
        bus = route.get("route_type") == "714" or "(NAD)" in route.get("route_short_name", "")
        operator = next((o for o in OPERATORS if o.lower() in agencies.get(route.get("agency_id", ""), "").lower()), "")
        name = known["route_short_name"] if known and not bus else (short.split()[0] if short else "Vlak")
        # „RJ“ od RegioJetu a „rj“ (railjet) Českých drah by se pletly.
        if not known and not bus and operator in ("RegioJet", "Leo Express"):
            name = operator.replace(" Express", "")
        rid = f"vl:{'n' if bus else 't'}:{name}"
        if rid not in routes_raw:
            look = known or route
            routes_raw[rid] = {"route_short_name": name, "route_type": "3" if bus else "2",
                               "route_color": look.get("route_color", "") or "1b4f9c",
                               "route_text_color": look.get("route_text_color", "") or "ffffff",
                               "is_substitute_transport": "1" if bus else "0"}
        trips["vl:" + tid] = (rid, masks[t["service_id"]], tidy(t.get("trip_headsign", "")), f"{short}, {operator}" if operator else short, "",
                              t.get("wheelchair_accessible", "") or "0")
        by_trip["vl:" + tid] = times[tid]
    return len(czech)


def city_stop_name(name: str) -> str:
    """„Pardubice,Slovany,točna“ -> „Slovany, točna“; „17.listopadu“ -> „17. listopadu“."""
    parts = [p.strip() for p in (name or "").split(",")]
    parts = [p for p in parts if p and p != "Pardubice"]
    return re.sub(r"\.(?=[^\W\d])", ". ", ", ".join(parts)) or name


def add_city(z, days, trips, by_trip, routes_raw, stops_by_id) -> int:
    """Přilije pardubickou MHD: jen jízdní řád, živé polohy dopravce nezveřejňuje."""
    masks = service_masks(z, days)
    routes = {r["route_id"]: r for r in rows(z, "routes.txt")
              if r.get("agency_id") == CITY_AGENCY and r.get("route_short_name") not in CITY_SKIP}
    incoming = {r["trip_id"]: r for r in rows(z, "trips.txt")
                if r["route_id"] in routes and masks.get(r["service_id"], 0)}
    cols = ("trip_id", "stop_sequence", "stop_id", "arrival_time", "departure_time", "pickup_type", "drop_off_type")
    times: dict[str, list] = defaultdict(list)
    for tid, seq, stop, arr, dep, pickup, drop in table(z, "stop_times.txt", cols):
        if tid not in incoming:
            continue
        flags = (FLAG_NO_BOARD if pickup == "1" else 0) | (FLAG_NO_ALIGHT if drop == "1" else 0) | (
            FLAG_REQUEST if "3" in (pickup, drop) else 0)
        times[tid].append((int(seq), sys.intern("pu:" + stop), secs(arr), secs(dep), flags, 0.0))
    used = {x[1] for list_ in times.values() for x in list_}
    stops = {"pu:" + r["stop_id"]: r for r in rows(z, "stops.txt") if "pu:" + r["stop_id"] in used}
    nodes: dict[str, int] = {}
    for sid in sorted(used):
        s = stops[sid]
        name = city_stop_name(s["stop_name"])
        stops_by_id[sid] = {"stop_name": name, "stop_lat": s["stop_lat"], "stop_lon": s["stop_lon"],
                            "platform_code": s.get("platform_code", ""), "zone_id": "",
                            "wheelchair_boarding": s.get("wheelchair_boarding", ""),
                            "asw_node_id": str(30_000_000 + nodes.setdefault(name, len(nodes)))}
    for tid, list_ in times.items():
        t = incoming[tid]
        route = routes[t["route_id"]]
        rid = "pu:" + t["route_id"]
        if rid not in routes_raw:
            routes_raw[rid] = {"route_short_name": route["route_short_name"],
                               "route_type": "11" if route.get("route_type") == "800" else "3",
                               "route_color": route.get("route_color", ""),
                               "route_text_color": route.get("route_text_color", ""),
                               "is_substitute_transport": "0"}
        trips["pu:" + tid] = (rid, masks[t["service_id"]], city_stop_name(t.get("trip_headsign", "")), "", "",
                              t.get("wheelchair_accessible", "") or "0")
        by_trip["pu:" + tid] = list_
    return len(times)


def interpolate(times):
    """Doplní chybějící časy (GTFS je dovoluje) lineárně mezi známými."""
    n = len(times)
    known = [i for i, t in enumerate(times) if t is not None]
    if not known or known[0] != 0 or known[-1] != n - 1:
        return None
    out = list(times)
    for a, b in zip(known, known[1:]):
        for i in range(a + 1, b):
            out[i] = times[a] + (times[b] - times[a]) * (i - a) // (b - a)
    return out


def build_patterns(trips, by_trip):
    """Seskupí spoje se stejnou posloupností zastávek a rozdělí je do nepředbíhajících se pruhů."""
    patterns: dict[tuple, dict] = {}
    skipped = 0
    for tid, stops in by_trip.items():
        stops.sort(key=lambda s: s[0])
        if len(stops) < 2:
            skipped += 1
            continue
        arr = interpolate([s[2] if s[2] is not None else s[3] for s in stops])
        dep = interpolate([s[3] if s[3] is not None else s[2] for s in stops])
        if arr is None or dep is None:
            skipped += 1
            continue
        route_id, mask, headsign, short, shape, wheelchair = trips[tid]
        key = (route_id, tuple(s[1] for s in stops), tuple(s[4] for s in stops))
        p = patterns.get(key)
        if p is None:
            p = patterns[key] = {
                "route": route_id,
                "stops": key[1],
                "flags": key[2],
                "dists": [s[5] for s in stops],
                "trips": [],
                "shapes": Counter(),
                "headsigns": Counter(),
            }
        start = dep[0]
        profile = []
        prev = start
        for a, d in zip(arr, dep):
            profile.append(a - prev)
            profile.append(d - a)
            prev = d
        train = len(stops[0]) > 6
        platforms = tuple(s[6] for s in stops) if train else ()
        # Pořadová čísla zastavení potřebují živá data vlaků.
        sequences = tuple(s[0] for s in stops) if train else ()
        p["trips"].append((start, tuple(profile), mask, headsign, short, wheelchair == "2", platforms, sequences))
        p["shapes"][shape] += 1
        p["headsigns"][headsign] += 1

    lanes = []
    for p in patterns.values():
        p["trips"].sort(key=lambda t: (t[0], t[1]))
        buckets: list[list] = []
        last_times: list[list] = []
        for trip in p["trips"]:
            times = []
            t = trip[0]
            for i, v in enumerate(trip[1]):
                t += v
                times.append(t)
            for b, last in enumerate(last_times):
                if all(x >= y for x, y in zip(times, last)):
                    buckets[b].append(trip)
                    last_times[b] = times
                    break
            else:
                buckets.append([trip])
                last_times.append(times)
        for bucket in buckets:
            lanes.append({**p, "trips": bucket})
    return lanes, skipped


def build_footpaths(stop_list, node_of, level_extra, banks, pathway_pairs, exits_at=None):
    """Pěší přestupy: stejný uzel do 450 m, jinak do 250 m bez vody v cestě."""
    cell = 0.004
    grid: dict[tuple[int, int], list[int]] = defaultdict(list)
    for i, s in enumerate(stop_list):
        grid[(int(s["lat"] / cell), int(s["lon"] / cell))].append(i)
    nodes: dict[str, list[int]] = defaultdict(list)
    for i, s in enumerate(stop_list):
        if node_of[i]:
            nodes[node_of[i]].append(i)

    edges: dict[tuple[int, int], int] = {}

    def add(i, j, seconds):
        key = (min(i, j), max(i, j))
        if key not in edges or seconds < edges[key]:
            edges[key] = seconds

    exits_at = exits_at or {}

    def walking(a, b):
        return haversine_m(a, b) * 1.3 / 1.15

    def walk_seconds(i, j, base):
        a, b = stop_list[i], stop_list[j]
        pa, pb = (a["lat"], a["lon"]), (b["lat"], b["lon"])
        # Z metra se jde ven skutečným východem a od něj k zastávce; počítat
        # cestu stanicí a k tomu ještě vzdálenost od nástupiště by bylo dvakrát.
        for metro, other in ((i, pb), (j, pa)):
            if metro in exits_at and (i in exits_at) != (j in exits_at):
                return int(round(base + min(sec + walking((la, lo), other) for la, lo, sec in exits_at[metro])))
        return int(round(base + walking(pa, pb) + level_extra.get(i, 0) + level_extra.get(j, 0)))

    for members in nodes.values():
        for x, i in enumerate(members):
            for j in members[x + 1:]:
                a, b = stop_list[i], stop_list[j]
                if haversine_m((a["lat"], a["lon"]), (b["lat"], b["lon"])) <= 450:
                    add(i, j, walk_seconds(i, j, 30))

    for i, s in enumerate(stop_list):
        cy, cx = int(s["lat"] / cell), int(s["lon"] / cell)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for j in grid.get((cy + dy, cx + dx), ()):
                    if j <= i or (node_of[i] and node_of[i] == node_of[j]):
                        continue
                    t = stop_list[j]
                    if haversine_m((s["lat"], s["lon"]), (t["lat"], t["lon"])) > 250:
                        continue
                    if banks and water_crossed((s["lat"], s["lon"]), (t["lat"], t["lon"]), banks):
                        continue
                    add(i, j, walk_seconds(i, j, 60))

    # Přestupní doby metra z transfers.txt/pathways mají přednost před odhadem.
    for (i, j), seconds in pathway_pairs.items():
        edges[(min(i, j), max(i, j))] = seconds
    return [[i, j, s] for (i, j), s in sorted(edges.items())]


# --------------------------------------------------------------------------- #
# Metro: nástupiště, vozy, výstupy (z pathways.txt a vehicle_boardings.txt)
# --------------------------------------------------------------------------- #

PATH_MODE = {"1": "walkway", "2": "stairs", "3": "travelator", "4": "escalator",
             "5": "elevator", "6": "gate_in", "7": "gate_out"}
PATH_DEFAULT_SEC = {"1": 30, "2": 45, "3": 25, "4": 40, "5": 60, "6": 8, "7": 8}
STEP_FREE_MODES = {"1", "3", "5", "6", "7"}


def build_metro(z, stops_by_id):
    levels = {r["level_id"]: float(r["level_index"]) for r in rows(z, "levels.txt") if r.get("level_index")}
    car_of_area = {r["boarding_area_id"]: int(r["child_sequence"])
                   for r in rows(z, "vehicle_boardings.txt") if r["vehicle_category_id"] == "metro_vlak"}
    car_count = sum(1 for r in rows(z, "vehicle_couplings.txt") if r["parent_id"] == "metro_vlak") or 5
    edges: dict[str, list] = defaultdict(list)
    signs: dict[str, str] = {}
    for p in rows(z, "pathways.txt"):
        sec = int(float(p.get("traversal_time") or 0)) or PATH_DEFAULT_SEC.get(p["pathway_mode"], 30)
        a, b, mode = p["from_stop_id"], p["to_stop_id"], p["pathway_mode"]
        edges[a].append((b, sec, mode, (p.get("signposted_as") or "").strip('"').strip()))
        if p.get("is_bidirectional") == "1":
            edges[b].append((a, sec, mode, (p.get("reversed_signposted_as") or "").strip('"').strip()))
        if p.get("signposted_as") and stops_by_id.get(b, {}).get("location_type") == "2":
            signs[b] = p["signposted_as"]
        if p.get("reversed_signposted_as") and stops_by_id.get(a, {}).get("location_type") == "2":
            signs[a] = p["reversed_signposted_as"]

    def station_of(sid):
        seen = set()
        cur = stops_by_id.get(sid)
        while cur and cur.get("parent_station") in stops_by_id and cur["stop_id"] not in seen:
            seen.add(cur["stop_id"])
            cur = stops_by_id[cur["parent_station"]]
        return cur

    def dijkstra(source, step_free=False):
        import heapq
        dist = {source: 0}
        prev = {}
        queue = [(0, source)]
        while queue:
            d, u = heapq.heappop(queue)
            if d > dist.get(u, 1e18):
                continue
            for to, sec, mode, sign in edges.get(u, ()):
                if step_free and mode not in STEP_FREE_MODES:
                    continue
                nd = d + sec
                if nd < dist.get(to, 1e18):
                    dist[to] = nd
                    prev[to] = (u, sec, mode, sign)
                    heapq.heappush(queue, (nd, to))
        return dist, prev

    def level_of(sid):
        lid = stops_by_id.get(sid, {}).get("level_id")
        return levels.get(lid) if lid else None

    def steps_to(prev, target):
        chain = []
        cur = target
        while cur in prev:
            u, sec, mode, sign = prev[cur]
            chain.append((u, cur, sec, mode, sign))
            cur = u
        chain.reverse()
        out = []
        for u, v, sec, mode, sign in chain:
            kind = PATH_MODE.get(mode, "walkway")
            step = {"mode": kind, "sec": sec}
            if kind in ("escalator", "stairs", "elevator"):
                lu, lv = level_of(u), level_of(v)
                if lu is not None and lv is not None and lu != lv:
                    step["dir"] = "nahoru" if lv > lu else "dolů"
            if sign:
                step["sign"] = sign
            if out and out[-1]["mode"] == "walkway" and kind == "walkway":
                out[-1]["sec"] += sec
                if sign:
                    out[-1]["sign"] = sign
            else:
                out.append(step)
        return out

    def coords(s):
        try:
            return round(float(s["stop_lat"]), 6), round(float(s["stop_lon"]), 6)
        except (KeyError, ValueError):
            return None

    stations: dict[str, dict] = {}
    for sid, s in stops_by_id.items():
        if s.get("location_type") != "4" or sid not in car_of_area:
            continue
        platform = stops_by_id.get(s.get("parent_station", ""))
        if not platform:
            continue
        station = station_of(platform["stop_id"])
        st = stations.setdefault(station["stop_id"], {"name": tidy(station.get("stop_name") or platform.get("stop_name")), "tracks": {}})
        track = st["tracks"].setdefault(platform["stop_id"], {"platformCode": platform.get("platform_code", ""), "areas": []})
        c = coords(s)
        if c:
            track["areas"].append({"id": sid, "car": car_of_area[sid], "lat": c[0], "lng": c[1]})

    exits_of = defaultdict(list)
    for sid, s in stops_by_id.items():
        if s.get("location_type") == "2":
            st = station_of(sid)
            if st:
                exits_of[st["stop_id"]].append(sid)

    out = []
    exit_seconds = {}  # nástupiště -> nejrychlejší cesta ven (s)
    exit_points = {}  # nástupiště -> [(lat, lon, sekundy z nástupiště k východu)]
    transfer_seconds = {}  # (nástupiště, nástupiště) -> čas chodbami (s)
    for stid, st in stations.items():
        tracks = []
        for pid, track in st["tracks"].items():
            area_dist = [(a["car"], dijkstra(a["id"]), dijkstra(a["id"], True)) for a in track["areas"]]
            if not area_dist:
                continue
            exits = []
            for ex in exits_of.get(stid, []):
                best = min(((d[0].get(ex), car, d[1]) for car, d, _ in area_dist if ex in d[0]), default=None,
                           key=lambda x: x[0])
                free = min(((d[0].get(ex), car, d[1]) for car, _, d in area_dist if ex in d[0]), default=None,
                           key=lambda x: x[0])
                if not best:
                    continue
                e = stops_by_id[ex]
                c = coords(e)
                entry = {"exit": e.get("stop_name") or ex, "signpost": signs.get(ex, ""), "car": best[1],
                         "sec": int(best[0]), "steps": steps_to(best[2], ex)}
                if c:
                    entry["lat"], entry["lng"] = c
                if free:
                    entry["stepFree"] = {"car": free[1], "sec": int(free[0]), "steps": steps_to(free[2], ex)}
                # Cesta dovnitř: od východu na nástupiště, s cedulemi ve směru chůze.
                dist_in, prev_in = dijkstra(ex)
                reach = [(dist_in[a["id"]], a["id"]) for a in track["areas"] if a["id"] in dist_in]
                if reach:
                    sec_in, area = min(reach)
                    entry["in"] = {"sec": int(sec_in), "steps": steps_to(prev_in, area)}
                exits.append(entry)
            exits.sort(key=lambda x: x["car"])
            if exits:
                exit_seconds[pid] = min(x["sec"] for x in exits)
                points = {}
                for x in exits:
                    if "lat" in x:
                        key = (x["lat"], x["lng"])
                        points[key] = min(points.get(key, 10**9), min(x["sec"], 420))
                if points:
                    exit_points[pid] = [(la, lo, sec) for (la, lo), sec in points.items()]
            transfers = []
            for other_id, other in st["tracks"].items():
                if other_id == pid:
                    continue
                targets = [other_id] + [a["id"] for a in other["areas"]]
                best = None
                for car, (dist, prev), _ in area_dist:
                    for t in targets:
                        if t in dist and (best is None or dist[t] < best[0]):
                            best = (dist[t], car, prev, t)
                if not best:
                    continue
                c = coords(stops_by_id[other_id])
                entry = {"platformId": other_id, "car": best[1], "sec": int(best[0]), "steps": steps_to(best[2], best[3])}
                if c:
                    entry["lat"], entry["lng"] = c
                transfers.append(entry)
                transfer_seconds[(pid, other_id)] = int(best[0])
            areas = sorted(({k: a[k] for k in ("car", "lat", "lng")} for a in track["areas"]), key=lambda a: a["car"])
            c = coords(stops_by_id[pid])
            t = {"platformId": pid, "platformCode": track["platformCode"], "cars": [a["car"] for a in areas],
                 "areas": areas, "exits": exits}
            if c:
                t["lat"], t["lng"] = c
            if transfers:
                t["transfers"] = transfers
            tracks.append(t)
        if any(t["exits"] for t in tracks):
            out.append({"station": st["name"], "stationId": stid, "carCount": car_count, "tracks": tracks})
    out.sort(key=lambda s: s["station"])
    return {"network": "PID", "carCount": car_count, "stations": out}, exit_seconds, transfer_seconds, exit_points


# --------------------------------------------------------------------------- #
# Tvary tratí
# --------------------------------------------------------------------------- #

def thin(pts, min_m: float = 4.0):
    """Hrubé proředění před Douglas-Peuckerem: body těsně vedle sebe nic nepřidají."""
    out = [pts[0]]
    lat0 = math.radians(pts[0][1])
    kx, ky = 111320 * math.cos(lat0), 110574
    for p in pts[1:-1]:
        q = out[-1]
        if abs(p[1] - q[1]) * ky + abs(p[2] - q[2]) * kx >= min_m:
            out.append(p)
    if len(pts) > 1:
        out.append(pts[-1])
    return out


def at_distances(pts, wanted):
    """Doplní do tvaru bod přesně na vzdálenosti každé zastávky, vrací (body, indexy těch bodů).

    Bez toho zjednodušení zahodí bod u stanice na rovném úseku a výřez trati
    mezi nástupem a výstupem začne o stovky metrů jinde."""
    out, marks, todo, k, prev = [], set(), sorted(wanted), 0, None
    for p in pts:
        while k < len(todo) and todo[k] <= p[3]:
            d = todo[k]
            if prev is not None and d < p[3]:
                f = (d - prev[3]) / (p[3] - prev[3])
                marks.add(len(out))
                out.append((prev[0], prev[1] + (p[1] - prev[1]) * f, prev[2] + (p[2] - prev[2]) * f, d))
            else:
                marks.add(len(out))  # bod, který se přidá hned teď
            k += 1
        out.append(p)
        prev = p
    if k < len(todo) and out:
        marks.add(len(out) - 1)
    return out, marks


def read_shapes(z, wanted: dict):
    """shape_id -> (body, vzdálenosti). Soubor je řazený po tvarech, takže stačí jeden v paměti.

    `wanted`: u každého tvaru vzdálenosti zastávek, jejichž body musí zůstat."""
    out = {}
    buffers: dict[str, list] = defaultdict(list)
    current = None

    def finish(sid):
        pts = buffers.pop(sid, None)
        if not pts:
            return
        pts.sort()
        pts, marks = at_distances(thin(pts), wanted[sid])
        coords = [(p[1], p[2]) for p in pts]
        keep = sorted(set(simplify(coords, 5.0)) | marks)
        out[sid] = ([coords[i] for i in keep], [pts[i][3] for i in keep])

    cols = ("shape_id", "shape_pt_sequence", "shape_pt_lat", "shape_pt_lon", "shape_dist_traveled")
    for sid, seq, lat, lon, dist in table(z, "shapes.txt", cols):
        if sid != current:
            if current is not None and current not in out:
                finish(current)
            current = sid
        if sid in wanted and sid not in out:
            buffers[sid].append((int(seq), float(lat), float(lon), float(dist or 0)))
    for sid in list(buffers):
        finish(sid)
    return out


def nearest_index(dists: list[float], value: float, start: int) -> int:
    i = start
    n = len(dists)
    while i + 1 < n and abs(dists[i + 1] - value) <= abs(dists[i] - value):
        i += 1
    return i


# --------------------------------------------------------------------------- #
# Sestavení
# --------------------------------------------------------------------------- #

def build(zip_path: str, out_dir: str, water_path: str | None, feed_modified: str, today: dt.date,
          sanity: bool = True, trains_path: str | None = None, trains_modified: str = "",
          city_path: str | None = None, city_modified: str = "") -> None:
    started = time.time()
    z = zipfile.ZipFile(zip_path)
    info = next(rows(z, "feed_info.txt"), {})
    feed_start = dt.datetime.strptime(info.get("feed_start_date", today.strftime("%Y%m%d")), "%Y%m%d").date()
    feed_end = dt.datetime.strptime(info.get("feed_end_date", (today + dt.timedelta(days=13)).strftime("%Y%m%d")), "%Y%m%d").date()
    first = today - dt.timedelta(days=1)
    last = min(feed_end, today + dt.timedelta(days=MAX_DAYS_AHEAD))
    if last < today:
        raise SystemExit(f"Feed už neplatí (končí {feed_end}), nechávám předchozí data.")
    days = [first + dt.timedelta(days=i) for i in range((last - first).days + 1)]
    log(f"feed {feed_start} až {feed_end}, okno {days[0]} až {days[-1]}")

    masks = service_masks(z, days)
    routes_raw = {r["route_id"]: r for r in rows(z, "routes.txt")}
    stops_by_id = {r["stop_id"]: r for r in rows(z, "stops.txt")}
    trips = read_trips(z, masks)
    log(f"spoje v okně: {len(trips)}")
    by_trip = read_stop_times(z, trips)
    log(f"jízdní řády načteny ({len(by_trip)} spojů)")
    extra = []
    if trains_path:
        try:
            with zipfile.ZipFile(trains_path) as tz:
                count = add_trains(tz, days, trips, by_trip, routes_raw, stops_by_id)
            extra.append("vlaky")
            log(f"vlaky po republice: {count} spojů")
        except (KeyError, OSError, zipfile.BadZipFile) as e:
            log(f"vlaky se nepovedlo přidat, zůstávají jen vlaky PID: {e!r}")
    if city_path:
        try:
            with zipfile.ZipFile(city_path) as cz:
                count = add_city(cz, days, trips, by_trip, routes_raw, stops_by_id)
            extra.append("pardubice")
            log(f"Pardubice: {count} spojů")
        except (KeyError, OSError, zipfile.BadZipFile) as e:
            log(f"pardubickou MHD se nepovedlo přidat: {e!r}")
    lanes, skipped = build_patterns(trips, by_trip)
    del by_trip
    log(f"tras (vzorů): {len(lanes)}, přeskočené spoje: {skipped}")

    # --- zastávky (jen ty, kde něco staví) ----------------------------------
    used = {sid for p in lanes for sid in p["stops"]}
    ordered = sorted(used, key=lambda s: (int(stops_by_id.get(s, {}).get("asw_node_id") or 10**7), s))
    idx = {sid: i for i, sid in enumerate(ordered)}
    stop_list, node_of = [], []
    for sid in ordered:
        s = stops_by_id[sid]
        stop_list.append({"id": sid, "name": tidy(s["stop_name"]), "lat": float(s["stop_lat"]), "lon": float(s["stop_lon"]),
                          "pl": s.get("platform_code", ""), "z": s.get("zone_id", ""),
                          "wc": int(s.get("wheelchair_boarding") or 0)})
        node_of.append(s.get("asw_node_id") or "")

    metro, exit_seconds, transfer_seconds, exit_points = build_metro(z, stops_by_id)
    exits_at = {idx[p]: points for p, points in exit_points.items() if p in idx}
    level_extra = {idx[p]: min(sec, 240) for p, sec in exit_seconds.items() if p in idx}
    pathway_pairs = {(idx[a], idx[b]): max(60, sec) for (a, b), sec in transfer_seconds.items() if a in idx and b in idx}
    banks = load_water(water_path)
    footpaths = build_footpaths(stop_list, node_of, level_extra, banks, pathway_pairs, exits_at)
    log(f"zastávek {len(stop_list)}, pěších přestupů {len(footpaths)}, stanic metra {len(metro['stations'])}")

    # --- linky ---------------------------------------------------------------
    route_ids = sorted({p["route"] for p in lanes}, key=lambda r: (int(routes_raw[r]["route_type"]), r))
    ridx = {r: i for i, r in enumerate(route_ids)}
    routes_out = []
    for rid in route_ids:
        r = routes_raw[rid]
        flags = (1 if r.get("is_night") == "1" else 0) | (2 if r.get("is_regional") == "1" else 0) | (
            4 if r.get("is_substitute_transport") == "1" else 0)
        routes_out.append([r["route_short_name"], int(r["route_type"]), r.get("route_color", ""),
                           r.get("route_text_color", ""), flags])

    # --- vzory a spoje -------------------------------------------------------
    names: list[str] = []
    name_index: dict[str, int] = {}

    def name_id(text: str) -> int:
        i = name_index.get(text)
        if i is None:
            i = name_index[text] = len(names)
            names.append(text)
        return i

    masks_table: list[int] = []
    mask_index: dict[int, int] = {}

    def mask_id(mask: int) -> int:
        i = mask_index.get(mask)
        if i is None:
            i = mask_index[mask] = len(masks_table)
            masks_table.append(mask)
        return i

    lanes.sort(key=lambda p: (ridx[p["route"]], p["stops"]))
    patterns_out = []
    for p in lanes:
        headsign = p["headsigns"].most_common(1)[0][0] or stop_list[idx[p["stops"][-1]]]["name"]
        profiles: list[tuple] = []
        profile_index: dict[tuple, int] = {}
        starts, prof, svc = [], [], []
        other_heads, short_names, no_wc, platform_codes, sequence_codes = {}, {}, [], {}, {}
        prev_start = 0
        for n, (start, profile, mask, head, short, wheel_no, platforms, sequences) in enumerate(p["trips"]):
            if sequences and sequences != tuple(range(1, len(sequences) + 1)):
                sequence_codes[n] = ",".join(map(str, sequences))
            if any(platforms):
                platform_codes[n] = ";".join(platforms)
            k = profile_index.get(profile)
            if k is None:
                k = profile_index[profile] = len(profiles)
                profiles.append(profile)
            starts.append(start - prev_start)
            prev_start = start
            prof.append(k)
            svc.append(mask_id(mask))
            if head and head != headsign:
                other_heads[n] = name_id(head)
            if short:
                short_names[n] = short
            if wheel_no:
                no_wc.append(n)
        entry = {
            "r": ridx[p["route"]],
            "h": name_id(headsign),
            "s": [idx[s] for s in p["stops"]],
            "p": [list(x) for x in profiles],
            "t": starts,
            "i": prof,
            "c": svc,
        }
        if any(p["flags"]):
            entry["f"] = list(p["flags"])
        if other_heads:
            entry["hx"] = other_heads
        if short_names:
            entry["sn"] = short_names
        if no_wc:
            entry["nw"] = no_wc
        if platform_codes:
            entry["pf"] = platform_codes
        if sequence_codes:
            entry["sq"] = sequence_codes
        patterns_out.append(entry)

    # --- jízdné --------------------------------------------------------------
    fares = []
    seen = set()
    for f in rows(z, "fare_attributes.txt"):
        if f["fare_id"].startswith(("T30_", "T90_")):
            kc = int(float(f["price"]))
            minutes = int(f["transfer_duration"]) // 60 if f.get("transfer_duration") else None
            if (kc, minutes) not in seen:
                seen.add((kc, minutes))
                fares.append([kc, minutes])
    fares.sort()

    # --- zapsání --------------------------------------------------------------
    lats, lons, prev_lat, prev_lon = [], [], 0, 0
    for s in stop_list:
        lat, lon = round(s["lat"] * 1e5), round(s["lon"] * 1e5)
        lats.append(lat - prev_lat)
        lons.append(lon - prev_lon)
        prev_lat, prev_lon = lat, lon
    timetable = {
        "v": FORMAT,
        "days": [d.strftime("%Y%m%d") for d in days],
        "stops": {
            "id": [s["id"] for s in stop_list],
            "n": [name_id(s["name"]) for s in stop_list],
            "lat": lats,
            "lon": lons,
            "pl": [s["pl"] for s in stop_list],
            "z": [s["z"] for s in stop_list],
            "node": [int(n) if n else 0 for n in node_of],
            "wc": [s["wc"] for s in stop_list],
            "ex": {str(i): sec for i, sec in level_extra.items()},
            "xt": {str(i): [[round(la * 1e5), round(lo * 1e5), int(sec)] for la, lo, sec in points]
                   for i, points in sorted(exits_at.items())},
        },
        "names": names,
        "routes": routes_out,
        "patterns": patterns_out,
        "masks": masks_table,
        "foot": footpaths,
        "fares": fares,
    }

    if sanity:
        check_sanity(timetable, routes_out, days, today)

    wanted = defaultdict(set)
    for p in lanes:
        wanted[p["shapes"].most_common(1)[0][0]].update(p["dists"])
    shapes = read_shapes(z, wanted)
    per_route: dict[int, dict] = defaultdict(dict)
    for pi, p in enumerate(lanes):
        shape = shapes.get(p["shapes"].most_common(1)[0][0])
        if not shape:
            continue
        points, dists = shape
        indexes, cursor = [], 0
        for d in p["dists"]:
            cursor = nearest_index(dists, d, cursor)
            indexes.append(cursor)
        per_route[ridx[p["route"]]][str(pi)] = {"g": encode_polyline(points), "i": indexes}

    # Soubory s verzí se cachují natrvalo, takže verze musí krýt i metro a tvary.
    payload = json.dumps(timetable, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    digest = hashlib.sha256(payload)
    for part in (metro, per_route):
        digest.update(json.dumps(part, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8"))
    version = digest.hexdigest()[:12]
    os.makedirs(out_dir, exist_ok=True)

    tt_name = f"tt-{version}.json"
    write_json(os.path.join(out_dir, tt_name), timetable)
    metro_name = f"metro-{version}.json"
    write_json(os.path.join(out_dir, metro_name), metro)

    shape_dir = f"shapes-{version}"
    os.makedirs(os.path.join(out_dir, shape_dir), exist_ok=True)
    for r, data in per_route.items():
        write_json(os.path.join(out_dir, shape_dir, f"{r}.json"), data)
    log(f"tvary tratí: {len(per_route)} linek")

    size = os.path.getsize(os.path.join(out_dir, tt_name + ".gz"))
    today_bit = 1 << days.index(today)
    meta = {
        "format": FORMAT,
        "builder": builder_id(),
        "version": version,
        "built": dt.datetime.now(TZ).isoformat(timespec="seconds"),
        "feedModified": feed_modified,
        "trainsModified": trains_modified,
        "cityModified": city_modified,
        "extra": extra,
        "feedStart": feed_start.isoformat(),
        "feedEnd": feed_end.isoformat(),
        "firstDay": days[0].isoformat(),
        "lastDay": days[-1].isoformat(),
        "timetable": tt_name,
        "timetableBytes": size,
        "metro": metro_name,
        "shapes": shape_dir,
        "stats": {
            "stops": len(stop_list),
            "routes": len(routes_out),
            "patterns": len(patterns_out),
            "tripsToday": sum(1 for p in patterns_out for c in p["c"] if masks_table[c] & today_bit),
            "metroStations": len(metro["stations"]),
        },
    }
    tmp = os.path.join(out_dir, "meta.json.part")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    os.replace(tmp, os.path.join(out_dir, "meta.json"))
    prune(out_dir, keep=version)
    log(f"hotovo za {time.time() - started:.0f} s: verze {version}, tt {size / 1e6:.2f} MB gzip, "
        f"spojů dnes {meta['stats']['tripsToday']}")


def check_sanity(tt, routes_out, days, today):
    """Brzda před zveřejněním nesmyslu."""
    metro_lines = {r[0] for r in routes_out if r[1] == 1}
    bit = 1 << days.index(today)
    trips_today = sum(1 for p in tt["patterns"] for c in p["c"] if tt["masks"][c] & bit)
    problems = []
    if not {"A", "B", "C"} <= metro_lines:
        problems.append(f"chybí metro (mám {sorted(metro_lines)})")
    if len(tt["stops"]["id"]) < 5000:
        problems.append(f"jen {len(tt['stops']['id'])} zastávek")
    if trips_today < 8000:
        problems.append(f"dnes jen {trips_today} spojů")
    if problems:
        raise SystemExit("Data vypadají rozbitě, nezveřejňuji: " + ", ".join(problems))


def prune(out_dir: str, keep: str) -> None:
    """Smaže staré verze, poslední tři nechá (appky s otevřenou stránkou)."""
    versions = []
    for name in os.listdir(out_dir):
        if name.startswith("tt-") and name.endswith(".json"):
            versions.append((os.path.getmtime(os.path.join(out_dir, name)), name[3:-5]))
    versions.sort(reverse=True)
    good = {keep} | {v for _, v in versions[:KEEP_VERSIONS]}
    for name in os.listdir(out_dir):
        path = os.path.join(out_dir, name)
        for prefix in ("tt-", "metro-", "shapes-"):
            if name.startswith(prefix):
                version = name[len(prefix):].split(".")[0]
                if version not in good:
                    shutil.rmtree(path) if os.path.isdir(path) else os.remove(path)


def builder_id() -> str:
    """Otisk tohohle skriptu: po jeho úpravě se data postaví znovu i ze stejného feedu."""
    with open(__file__, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()[:8]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.strip().split("\n")[0])
    ap.add_argument("--out", required=True)
    ap.add_argument("--zip", help="hotový PID_GTFS.zip (jinak se stáhne)")
    ap.add_argument("--cache", help="kam ukládat stažený feed (výchozí: <out>/../cache)")
    ap.add_argument("--water", help="water.json s břehy Vltavy a Berounky")
    ap.add_argument("--today", help="YYYY-MM-DD (testy)")
    ap.add_argument("--trains", help="hotový GTFS vlaků (jinak se stáhne)")
    ap.add_argument("--city", help="hotový GTFS Pardubic (jinak se stáhne)")
    ap.add_argument("--no-extra", action="store_true", help="jen PID, bez dalších sítí")
    args = ap.parse_args()
    today = dt.date.fromisoformat(args.today) if args.today else dt.datetime.now(TZ).date()
    cache = args.cache or os.path.join(os.path.dirname(os.path.abspath(args.out)), "cache")
    extras = {"trains": (args.trains, ""), "city": (args.city, "")}
    for key, url, name in (("trains", TRAINS_URL, "vlaky.zip"), ("city", CITY_URL, "pardubice.zip")):
        if extras[key][0] or args.no_extra or args.zip:
            continue
        try:
            extras[key] = download_feed(cache, url, name)
        except SystemExit as e:
            log(f"{name} se nestáhl: {e}")
    (trains, trains_modified), (city, city_modified) = extras["trains"], extras["city"]
    if args.zip:
        zip_path, modified = args.zip, email.utils.formatdate(os.path.getmtime(args.zip), usegmt=True)
    else:
        zip_path, modified = download_feed(cache)
        meta_path = os.path.join(args.out, "meta.json")
        if os.path.exists(meta_path):
            with open(meta_path, encoding="utf-8") as f:
                old = json.load(f)
            if (old.get("feedModified") == modified and old.get("format") == FORMAT
                    and old.get("trainsModified", "") == trains_modified
                    and old.get("cityModified", "") == city_modified
                    and old.get("builder") == builder_id()
                    and old.get("firstDay") == (today - dt.timedelta(days=1)).isoformat()):
                log("nic nového, data zůstávají")
                return
    build(zip_path, args.out, args.water, modified, today, trains_path=trains, trains_modified=trains_modified,
          city_path=city, city_modified=city_modified)


if __name__ == "__main__":
    main()
