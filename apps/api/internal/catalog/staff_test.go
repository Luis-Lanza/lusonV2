package catalog

import (
	"bytes"
	"encoding/json"
	"reflect"
	"testing"

	"luson/api/fixtures"
)

func theStaffOperators() []StaffOperator {
	return []StaffOperator{
		{LocationID: 2, Branch: "SUC 1", Username: "rodrigo.fernandez", DisplayName: "RODRIGO FERNANDEZ"},
		{LocationID: 3, Branch: "SUC 2", Username: "rodrigo.castro", DisplayName: "RODRIGO CASTRO"},
		{LocationID: 4, Branch: "SUC 3", Username: "romel.gallardo", DisplayName: "ROMEL GALLARDO"},
		{LocationID: 5, Branch: "SUC 4", Username: "sebastian.velasquez", DisplayName: "SEBASTIAN VELASQUEZ"},
		{LocationID: 6, Branch: "SUC 5", Username: "oriel.cardozo", DisplayName: "ORIEL CARDOZO"},
		{LocationID: 7, Branch: "SUC 6", Username: "fernando.tola", DisplayName: "FERNANDO TOLA"},
	}
}

func theStaffCommissions() []StaffCommission {
	return []StaffCommission{
		{BranchLocationID: 2, Branch: "SUC 1", SourcePago: "Sueldo fijo", CommissionRatePercent: "0.00"},
		{BranchLocationID: 3, Branch: "SUC 2", SourcePago: "4.5%", CommissionRatePercent: "4.50"},
		{BranchLocationID: 4, Branch: "SUC 3", SourcePago: "Sueldo fijo + 3%", CommissionRatePercent: "3.00"},
		{BranchLocationID: 5, Branch: "SUC 4", SourcePago: "Sueldo fijo", CommissionRatePercent: "0.00"},
		{BranchLocationID: 6, Branch: "SUC 5", SourcePago: "Sueldo fijo + 3%", CommissionRatePercent: "3.00"},
		{BranchLocationID: 7, Branch: "SUC 6", SourcePago: "Sueldo fijo + 3%", CommissionRatePercent: "3.00"},
	}
}

func TestExactStaffFixture(t *testing.T) {
	staff, err := LoadStaff()
	if err != nil {
		t.Fatal(err)
	}
	if staff.SourceSHA != "8d24a19582c733c663bab7f0efaf182dec6a7c554fea2d7943977cf48297d381" {
		t.Fatalf("wrong staff source SHA: %q", staff.SourceSHA)
	}
	if staff.Sheet != "INFORMACION DE SUCURSALES" {
		t.Fatalf("wrong staff source sheet: %q", staff.Sheet)
	}
	if staff.WarehouseManager != "ARIEL COSON" {
		t.Fatalf("wrong warehouse manager: %q", staff.WarehouseManager)
	}
	if !reflect.DeepEqual(staff.Operators, theStaffOperators()) {
		t.Fatalf("operators differ: %+v", staff.Operators)
	}
	if !reflect.DeepEqual(staff.Commissions, theStaffCommissions()) {
		t.Fatalf("commissions differ: %+v", staff.Commissions)
	}
	source, err := LoadSource()
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(source.Staff, staff) {
		t.Fatal("the one source must carry the staff and commission fixture")
	}
	if len(fixtures.Staff) == 0 {
		t.Fatal("the embedded staff fixture must not be empty")
	}
}

func mutatedStaff(t *testing.T, mutate func(map[string]any)) []byte {
	t.Helper()
	decoder := json.NewDecoder(bytes.NewReader(fixtures.Staff))
	decoder.UseNumber()
	var document map[string]any
	if err := decoder.Decode(&document); err != nil {
		t.Fatal(err)
	}
	mutate(document)
	data, err := json.Marshal(document)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func staffOperators(document map[string]any) []any {
	return document["operators"].([]any)
}

func staffCommissions(document map[string]any) []any {
	return document["commissions"].([]any)
}

func TestStaffFixtureRefusals(t *testing.T) {
	for _, c := range []struct {
		name   string
		data   []byte
		mutate func(map[string]any)
	}{
		{name: "empty file", data: []byte{}},
		{name: "malformed", data: []byte(`{"source_sha256":`)},
		{name: "trailing content", data: append(append([]byte(nil), fixtures.Staff...), []byte(" {}")...)},
		{name: "not an object", data: []byte(`[]`)},
		{name: "unknown field", mutate: func(d map[string]any) { d["imported_at"] = "2026-12-05" }},
		{name: "unknown operator field", mutate: func(d map[string]any) { staffOperators(d)[0].(map[string]any)["note"] = "x" }},
		{name: "unknown commission field", mutate: func(d map[string]any) { staffCommissions(d)[0].(map[string]any)["note"] = "x" }},
		{name: "wrong source sha", mutate: func(d map[string]any) {
			d["source_sha256"] = "0000000000000000000000000000000000000000000000000000000000000000"
		}},
		{name: "wrong sheet", mutate: func(d map[string]any) { d["sheet"] = "PRECIOS" }},
		{name: "wrong warehouse manager", mutate: func(d map[string]any) { d["warehouse_manager"] = "OTRO ENCARGADO" }},
		{name: "missing operators", mutate: func(d map[string]any) { d["operators"] = []any{} }},
		{name: "five operators", mutate: func(d map[string]any) {
			ops := staffOperators(d)
			d["operators"] = ops[:5]
		}},
		{name: "seven operators", mutate: func(d map[string]any) {
			ops := staffOperators(d)
			d["operators"] = append(ops, ops[len(ops)-1])
		}},
		{name: "operator at warehouse", mutate: func(d map[string]any) {
			staffOperators(d)[0].(map[string]any)["location_id"] = 1
		}},
		{name: "operator location out of range", mutate: func(d map[string]any) {
			staffOperators(d)[5].(map[string]any)["location_id"] = 8
		}},
		{name: "operator duplicate location", mutate: func(d map[string]any) {
			staffOperators(d)[1].(map[string]any)["location_id"] = 2
		}},
		{name: "operator swapped location", mutate: func(d map[string]any) {
			ops := staffOperators(d)
			ops[0].(map[string]any)["location_id"] = 3
			ops[1].(map[string]any)["location_id"] = 2
		}},
		{name: "invalid short username", mutate: func(d map[string]any) {
			staffOperators(d)[0].(map[string]any)["username"] = "ab"
		}},
		{name: "invalid username characters", mutate: func(d map[string]any) {
			staffOperators(d)[0].(map[string]any)["username"] = "rodrigo fernandez"
		}},
		{name: "duplicate username", mutate: func(d map[string]any) {
			ops := staffOperators(d)
			ops[1].(map[string]any)["username"] = ops[0].(map[string]any)["username"]
		}},
		{name: "wrong operator branch", mutate: func(d map[string]any) {
			staffOperators(d)[0].(map[string]any)["branch"] = "SUC 9"
		}},
		{name: "wrong display name", mutate: func(d map[string]any) {
			staffOperators(d)[0].(map[string]any)["display_name"] = "RODRIGO F."
		}},
		{name: "missing commissions", mutate: func(d map[string]any) { d["commissions"] = []any{} }},
		{name: "five commissions", mutate: func(d map[string]any) {
			commissions := staffCommissions(d)
			d["commissions"] = commissions[:5]
		}},
		{name: "seven commissions", mutate: func(d map[string]any) {
			commissions := staffCommissions(d)
			d["commissions"] = append(commissions, commissions[len(commissions)-1])
		}},
		{name: "commission at warehouse", mutate: func(d map[string]any) {
			staffCommissions(d)[0].(map[string]any)["branch_location_id"] = 1
		}},
		{name: "commission out of range", mutate: func(d map[string]any) {
			staffCommissions(d)[5].(map[string]any)["branch_location_id"] = 8
		}},
		{name: "commission duplicate branch", mutate: func(d map[string]any) {
			staffCommissions(d)[1].(map[string]any)["branch_location_id"] = 2
		}},
		{name: "commission swapped branch", mutate: func(d map[string]any) {
			commissions := staffCommissions(d)
			commissions[0].(map[string]any)["branch_location_id"] = 3
			commissions[1].(map[string]any)["branch_location_id"] = 2
		}},
		{name: "commission wrong branch label", mutate: func(d map[string]any) {
			staffCommissions(d)[0].(map[string]any)["branch"] = "SUC 9"
		}},
		{name: "commission wrong source pago", mutate: func(d map[string]any) {
			staffCommissions(d)[1].(map[string]any)["source_pago"] = "Sueldo fijo"
		}},
		{name: "commission noncanonical short rate", mutate: func(d map[string]any) {
			staffCommissions(d)[1].(map[string]any)["commission_rate_percent"] = "4.5"
		}},
		{name: "commission noncanonical three decimals", mutate: func(d map[string]any) {
			staffCommissions(d)[1].(map[string]any)["commission_rate_percent"] = "4.500"
		}},
		{name: "commission padded rate", mutate: func(d map[string]any) {
			staffCommissions(d)[1].(map[string]any)["commission_rate_percent"] = "04.50"
		}},
		{name: "commission negative rate", mutate: func(d map[string]any) {
			staffCommissions(d)[0].(map[string]any)["commission_rate_percent"] = "-1.00"
		}},
		{name: "commission rate over 100", mutate: func(d map[string]any) {
			staffCommissions(d)[1].(map[string]any)["commission_rate_percent"] = "100.01"
		}},
		{name: "commission rate mismatch", mutate: func(d map[string]any) {
			staffCommissions(d)[1].(map[string]any)["commission_rate_percent"] = "3.00"
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			data := c.data
			if c.mutate != nil {
				data = mutatedStaff(t, c.mutate)
			}
			if _, err := DecodeStaff(data); err == nil {
				t.Fatalf("accepted %s", c.name)
			}
		})
	}
}

func TestSourceValidateRejectsCorruptedStaff(t *testing.T) {
	source, err := LoadSource()
	if err != nil {
		t.Fatal(err)
	}
	for name, mutate := range map[string]func(*Staff){
		"missing operator":   func(staff *Staff) { staff.Operators = staff.Operators[:5] },
		"location one":       func(staff *Staff) { staff.Operators[0].LocationID = 1 },
		"duplicate username": func(staff *Staff) { staff.Operators[1].Username = staff.Operators[0].Username },
		"display name":       func(staff *Staff) { staff.Operators[0].DisplayName = "OTRO" },
		"manager":            func(staff *Staff) { staff.WarehouseManager = "OTRO" },
		"noncanonical rate":  func(staff *Staff) { staff.Commissions[1].CommissionRatePercent = "4.5" },
		"out of range":       func(staff *Staff) { staff.Commissions[1].CommissionRatePercent = "100.01" },
		"rate mismatch":      func(staff *Staff) { staff.Commissions[1].CommissionRatePercent = "3.00" },
		"source sha":         func(staff *Staff) { staff.SourceSHA = "0000" },
		"sheet":              func(staff *Staff) { staff.Sheet = "PRECIOS" },
	} {
		t.Run(name, func(t *testing.T) {
			broken := source
			broken.Staff.Operators = append([]StaffOperator(nil), source.Staff.Operators...)
			broken.Staff.Commissions = append([]StaffCommission(nil), source.Staff.Commissions...)
			mutate(&broken.Staff)
			if err := broken.Validate(); err == nil {
				t.Fatalf("Source.Validate accepted corrupted staff: %s", name)
			}
		})
	}
}
