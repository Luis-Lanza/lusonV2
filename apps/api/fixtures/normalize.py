"""Read the external XLSX using only stdlib; derive or compare the versioned fixtures.

The source workbook is read-only and is never copied into the repository. This script
derives and checks the three versioned files: fixtures/catalog.json (catalog entries and
prices with provenance), fixtures/staff.json (branch operators, commission rates and
the warehouse manager with provenance) and internal/catalog/locations.json (the seven
places).
"""
import argparse
import decimal
import hashlib
import json
from pathlib import Path
import xml.etree.ElementTree as ET
import zipfile

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

# Workbook sheet names, trimmed like every source value. The workbook stores the
# third one with surrounding whitespace; it refers to this sheet.
SHEETS = ["PRECIOS", "INFORMACION DE SUCURSALES", "PRODUCTOS COMPLEMENTARIOS"]
LOCATION_FILE = Path(__file__).resolve().parent.parent / "internal" / "catalog" / "locations.json"
STAFF_FILE = Path(__file__).with_name("staff.json")
OPERATOR_USERNAMES = {
    2: "rodrigo.fernandez",
    3: "rodrigo.castro",
    4: "romel.gallardo",
    5: "sebastian.velasquez",
    6: "oriel.cardozo",
    7: "fernando.tola",
}
PAGO_RATES = {
    "Sueldo fijo": "0.00",
    "4.5%": "4.50",
    "Sueldo fijo + 3%": "3.00",
}


def workbook_rows(archive):
    workbook = ET.fromstring(archive.read("xl/workbook.xml"))
    rels = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
    targets = {r.attrib["Id"]: r.attrib["Target"] for r in rels}
    strings = ["".join(si.itertext()) for si in ET.fromstring(
        archive.read("xl/sharedStrings.xml")).findall("m:si", NS)]
    rows_by_sheet = {}
    for sheet in workbook.findall("m:sheets/m:sheet", NS):
        trimmed = sheet.attrib["name"].strip()
        if trimmed not in SHEETS:
            continue
        if trimmed in rows_by_sheet:
            raise ValueError(f"Duplicate source sheet after trimming: {trimmed}")
        rid = sheet.attrib[f"{{{REL_NS}}}id"]
        target = targets[rid]
        target = target.lstrip("/") if target.startswith("/") else "xl/" + target
        rows = {}
        root = ET.fromstring(archive.read(target))
        for row in root.findall(".//m:row", NS):
            number = int(row.attrib["r"])
            cells = {}
            for cell in row.findall("m:c", NS):
                value = cell.find("m:v", NS)
                if value is None:
                    continue
                cells[cell.attrib["r"]] = strings[int(value.text)] if cell.get("t") == "s" else value.text
            if cells:
                rows[number] = cells
        rows_by_sheet[trimmed] = rows
    for name in SHEETS:
        if name not in rows_by_sheet:
            raise ValueError(f"Missing source sheet: {name}")
    return rows_by_sheet


def positive_decimal(text, label):
    try:
        value = decimal.Decimal(text.strip())
    except decimal.InvalidOperation as error:
        raise ValueError(f"Invalid {label}: {text!r}") from error
    if not value.is_finite() or value <= 0:
        raise ValueError(f"Invalid {label}: {text!r}")
    return value


def money(text, label, allow_zero=False):
    value = positive_decimal(text, label) if not allow_zero else decimal.Decimal(text.strip())
    if not value.is_finite() or value < 0 or (value == 0 and not allow_zero):
        raise ValueError(f"Invalid {label}: {text!r}")
    exponent = value.as_tuple().exponent
    if exponent < -2:
        raise ValueError(f"Too many decimals in {label}: {text!r}")
    return value


def parse_batteries(rows):
    entries = []
    brand = None
    brand_row = None
    for number in sorted(rows):
        if number < 4:
            continue
        cells = rows[number]
        raw_brand = cells.get(f"B{number}", "")
        if raw_brand.strip():
            brand = raw_brand.strip()
            brand_row = number
        model = cells.get(f"C{number}")
        if model is None:
            continue
        model = model.strip()
        if model == "Modelo":
            continue
        if brand is None or brand_row is None:
            raise ValueError(f"Battery row {number} has no brand")
        capacity = positive_decimal(cells[f"D{number}"], f"capacity row {number}")
        suggested = money(cells[f"E{number}"], f"branch suggested price row {number}")
        wholesale = money(cells[f"F{number}"], f"wholesale price row {number}")
        if suggested <= 50:
            raise ValueError(f"Branch suggested price cannot keep a positive minimum at row {number}")
        entries.append({
            "id": len(entries) + 1,
            "kind": "battery",
            "brand": brand,
            "model": model,
            "capacity_ah": capacity,
            "suggested_price": suggested,
            "wholesale_price": wholesale,
            "cells": [f"B{brand_row}", f"C{number}", f"D{number}"],
        })
    if len(entries) != 76:
        raise ValueError(f"Battery count {len(entries)} != 76")
    if len({entry["brand"] for entry in entries}) != 8:
        raise ValueError("Battery brand count != 8")
    return entries


def parse_products(rows):
    products = []
    for number in sorted(rows):
        if number < 8:
            continue
        cells = rows[number]
        name = cells[f"C{number}"].strip()
        if not name:
            raise ValueError(f"Complementary product row {number} has no name")
        price = money(cells[f"D{number}"], f"complementary product price row {number}")
        products.append({
            "id": 76 + len(products) + 1,
            "kind": "other",
            "name": name,
            "suggested_price": price,
            "cells": [f"C{number}", f"D{number}", "D6"],
        })
    if len(products) != 5:
        raise ValueError(f"Complementary product count {len(products)} != 5")
    return products


def parse_locations(rows):
    raw_names = []
    for number in sorted(rows):
        if number < 6:
            continue
        value = rows[number].get(f"B{number}", "").strip()
        if value:
            raw_names.append(value)
    if len(raw_names) != 7:
        raise ValueError(f"Location count {len(raw_names)} != 7")
    if raw_names[0] != "ALMACEN":
        raise ValueError(f"Warehouse cell changed: {raw_names[0]!r}")
    # The canonical warehouse name is Almacén (migration 014's immutable guard, S5/L4);
    # the sheet writes the same word in uppercase. Branch names load verbatim trimmed.
    names = ["Almacén"] + raw_names[1:]
    return {"locations": [{"id": index + 1, "name": name} for index, name in enumerate(names)]}


def parse_staff(rows, source_sha256):
    rows = {number: cells for number, cells in rows.items() if number >= 6 and cells.get(f"B{number}", "").strip()}
    if len(rows) != 7:
        raise ValueError(f"Branch row count {len(rows)} != 7")
    ordered = sorted(rows)
    warehouse = rows[ordered[0]]
    if warehouse.get(f"B{ordered[0]}", "").strip() != "ALMACEN":
        raise ValueError("Warehouse row changed in INFORMACION DE SUCURSALES")
    manager = warehouse.get(f"C{ordered[0]}", "").strip()
    if not manager:
        raise ValueError("Warehouse manager cell is empty")
    operators, commissions = [], []
    for index, number in enumerate(ordered[1:], start=2):
        cells = rows[number]
        branch = cells.get(f"B{number}", "").strip()
        display_name = cells.get(f"C{number}", "").strip()
        pago = cells.get(f"F{number}", "").strip()
        if branch != f"SUC {index - 1}" or not display_name:
            raise ValueError(f"Branch row {number} changed: {branch!r} / {display_name!r}")
        if pago not in PAGO_RATES:
            raise ValueError(f"Unknown PAGO value at row {number}: {pago!r}")
        operators.append({
            "location_id": index,
            "branch": branch,
            "username": OPERATOR_USERNAMES[index],
            "display_name": display_name,
        })
        commissions.append({
            "branch_location_id": index,
            "branch": branch,
            "source_pago": pago,
            "commission_rate_percent": PAGO_RATES[pago],
        })
    return {
        "source_sha256": source_sha256,
        "sheet": "INFORMACION DE SUCURSALES",
        "warehouse_manager": manager,
        "operators": operators,
        "commissions": commissions,
    }


def normalize(source):
    raw = Path(source).read_bytes()
    source_sha256 = hashlib.sha256(raw).hexdigest()
    with zipfile.ZipFile(source) as archive:
        rows = workbook_rows(archive)
    batteries = parse_batteries(rows["PRECIOS"])
    products = parse_products(rows["PRODUCTOS COMPLEMENTARIOS"])
    entries = batteries + products
    locations = parse_locations(rows["INFORMACION DE SUCURSALES"])
    staff = parse_staff(rows["INFORMACION DE SUCURSALES"], source_sha256)
    catalog = {
        "source_sha256": source_sha256,
        "sheets": SHEETS,
        "counts": {
            "locations": len(locations["locations"]),
            "battery_entries": len(batteries),
            "other_entries": len(products),
            "battery_variants": len(batteries) * 2,
            "other_variants": len(products),
        },
        "entries": entries,
    }
    return catalog, locations, staff


def exact_json(value, level=0):
    # Decimal is emitted as a JSON number, never through binary floating point.
    if isinstance(value, decimal.Decimal):
        return format(value.normalize(), "f")
    indent = "  " * (level + 1)
    closing = "  " * level
    if isinstance(value, dict):
        fields = [indent + json.dumps(k) + ": " + exact_json(v, level + 1)
                  for k, v in value.items()]
        return "{\n" + ",\n".join(fields) + "\n" + closing + "}"
    if isinstance(value, list):
        if all(isinstance(v, str) for v in value):
            return json.dumps(value, ensure_ascii=False)
        return "[\n" + ",\n".join(indent + exact_json(v, level + 1) for v in value) + "\n" + closing + "]"
    return json.dumps(value, ensure_ascii=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    catalog, locations, staff = normalize(args.source)
    catalog_target = Path(__file__).with_name("catalog.json")
    if args.write:
        catalog_target.write_text(exact_json(catalog) + "\n", encoding="utf-8")
        LOCATION_FILE.write_text(exact_json(locations) + "\n", encoding="utf-8")
        STAFF_FILE.write_text(exact_json(staff) + "\n", encoding="utf-8")
    else:
        actual_catalog = json.loads(catalog_target.read_text(encoding="utf-8"), parse_float=decimal.Decimal)
        assert actual_catalog == catalog, "Catalog fixture differs from source (including provenance)"
        actual_locations = json.loads(LOCATION_FILE.read_text(encoding="utf-8"))
        assert actual_locations == locations, "Locations fixture differs from source"
        actual_staff = json.loads(STAFF_FILE.read_text(encoding="utf-8"))
        assert actual_staff == staff, "Staff fixture differs from source (including provenance)"
        print("Source comparison passed: 7 locations, 76 batteries, 5 complementary products, 8 brands, 6 staff accounts, 6 commission rates; exact decimals")
