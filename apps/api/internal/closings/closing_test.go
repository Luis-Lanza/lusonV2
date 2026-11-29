package closings_test

import (
	"testing"

	"luson/api/internal/closings"
)

// materialLine is one corrected material line of a correction payload: the key its kind names and
// the absolute quantity the warehouse says the line should have been counted with (S2).
func materialLine(kind closings.MaterialKind, model string, material int64, quantity string) closings.MaterialCounted {
	return closings.MaterialCounted{Kind: kind, Model: model, MaterialID: material,
		Quantity: closings.Quantity(quantity)}
}

// TestCanonicalCorrectionAdmitsTheCorrectedMaterialSheet pins the fifth value of S2 on the domain's
// own canonicalizer: the corrected material list is the sheet's own line shape -- the one key its
// kind names and the canonical quantity of its unit -- it is canonical in its own order (the used
// lines by model and then the scrap ones by material id) and one line per key, and it is admitted
// beside the four values a correction already states.
func TestCanonicalCorrectionAdmitsTheCorrectedMaterialSheet(t *testing.T) {
	lines := []closings.MaterialCounted{
		materialLine(closings.MaterialKindUsed, "12N5_3B", 0, "12"),
		materialLine(closings.MaterialKindUsed, "NS60ZL", 0, "0"),
		materialLine(closings.MaterialKindScrap, "", 1, "12.500"),
		materialLine(closings.MaterialKindScrap, "", 7, "2.500"),
	}
	offer, err := closings.CanonicalCorrection(closings.CorrectionOffer{MaterialQuantities: lines})
	if err != nil {
		t.Fatalf("the canonical material list must be admitted: %v", err)
	}
	if !offer.Stated() || len(offer.MaterialQuantities) != len(lines) {
		t.Fatalf("the offer must state the material lines it carries: %+v", offer)
	}
	for index, line := range offer.MaterialQuantities {
		if line != lines[index] {
			t.Fatalf("the admitted line %d must be the caller's own line: %+v %+v",
				index, line, lines[index])
		}
	}
	// A corrected quantity of zero is a legitimate statement -- the line should not have been
	// counted with anything -- so it is the last case above and the list is admitted whole.
	if offer.MaterialQuantities[1].Quantity != "0" {
		t.Fatalf("a corrected quantity of zero must be admitted: %+v", offer.MaterialQuantities[1])
	}
	// The fifth value travels beside the four of 036: one correction corrects the sheet and the
	// rest of the document, and it is still one payload.
	mixed, err := closings.CanonicalCorrection(closings.CorrectionOffer{
		CountedQuantities:  []closings.Counted{{VariantID: 1, Quantity: 8}},
		CountedCash:        moneyPtr("300.00"),
		MaterialQuantities: lines[:2],
	})
	if err != nil || len(mixed.MaterialQuantities) != 2 || mixed.CountedCash == nil ||
		len(mixed.CountedQuantities) != 1 {
		t.Fatalf("the material sheet must be corrected beside the other values: %+v %v", mixed, err)
	}
}

// TestCanonicalCorrectionRefusesAnInadmissibleMaterialSheet pins the other half of S2: a list that
// is not the sheet's own shape is refused as a payload -- a repeated key, an order that is not the
// sheet's, a quantity that is not canonical for its unit, a key of the other kind and an empty
// list -- and nothing of a refused correction is stored.
func TestCanonicalCorrectionRefusesAnInadmissibleMaterialSheet(t *testing.T) {
	for name, lines := range map[string][]closings.MaterialCounted{
		// S5: a correction moves each key once, so the same key twice is a payload this domain
		// never applies.
		"same_used_key_twice": {
			materialLine(closings.MaterialKindUsed, "NS60ZL", 0, "7"),
			materialLine(closings.MaterialKindUsed, "NS60ZL", 0, "8"),
		},
		"same_scrap_key_twice": {
			materialLine(closings.MaterialKindScrap, "", 1, "12.500"),
			materialLine(closings.MaterialKindScrap, "", 1, "13.000"),
		},
		// S2: the list is canonical, so the used lines come first and by model, then the scrap
		// ones by material id.
		"scrap_before_used": {
			materialLine(closings.MaterialKindScrap, "", 1, "12.500"),
			materialLine(closings.MaterialKindUsed, "NS60ZL", 0, "7"),
		},
		"used_descending": {
			materialLine(closings.MaterialKindUsed, "NS60ZL", 0, "7"),
			materialLine(closings.MaterialKindUsed, "12N5_3B", 0, "8"),
		},
		"scrap_descending": {
			materialLine(closings.MaterialKindScrap, "", 7, "2.500"),
			materialLine(closings.MaterialKindScrap, "", 1, "12.500"),
		},
		// The quantity is the canonical text of the line's own unit: a battery is not divisible
		// and a kilogram keeps exactly three decimals.
		"fractional_unit": {materialLine(closings.MaterialKindUsed, "NS60ZL", 0, "7.5")},
		"padded_unit":     {materialLine(closings.MaterialKindUsed, "NS60ZL", 0, "07")},
		"negative_unit":   {materialLine(closings.MaterialKindUsed, "NS60ZL", 0, "-1")},
		"two_decimals":    {materialLine(closings.MaterialKindScrap, "", 1, "12.50")},
		"whole_kilograms": {materialLine(closings.MaterialKindScrap, "", 1, "12")},
		"four_decimals":   {materialLine(closings.MaterialKindScrap, "", 1, "12.5000")},
		"one_unit_scale":  {materialLine(closings.MaterialKindScrap, "", 1, "12.5")},
		// The key is the one its kind names and nothing else.
		"used_with_material": {materialLine(closings.MaterialKindUsed, "NS60ZL", 1, "7")},
		"scrap_with_model":   {materialLine(closings.MaterialKindScrap, "NS60ZL", 0, "12.500")},
		"unknown_material":   {materialLine(closings.MaterialKindScrap, "", 0, "12.500")},
		"unknown_kind":       {materialLine(closings.MaterialKind("battery"), "NS60ZL", 0, "7")},
		"lowercase_model":    {materialLine(closings.MaterialKindUsed, "ns60zl", 0, "7")},
		// A correction that states no line states nothing at all.
		"no_line": {},
	} {
		if _, err := closings.CanonicalCorrection(closings.CorrectionOffer{
			MaterialQuantities: lines,
		}); err == nil {
			t.Fatalf("the corrected material list %q must be refused", name)
		}
	}
	// An offer that states no value at all is still nothing to correct.
	if _, err := closings.CanonicalCorrection(closings.CorrectionOffer{}); err == nil {
		t.Fatal("a correction that states nothing must be refused")
	}
}

// TestParseSignedQuantityIsTheDeltasCanonicalText pins the text one material effect publishes (S3):
// the canonical quantity of the line's own unit with its sign, never zero, because an applied delta
// that moved nothing is not a delta and would be published as a correction that corrected nothing.
func TestParseSignedQuantityIsTheDeltasCanonicalText(t *testing.T) {
	for _, admitted := range []struct {
		kind closings.MaterialKind
		text string
	}{
		{closings.MaterialKindUsed, "3"},
		{closings.MaterialKindUsed, "-3"},
		{closings.MaterialKindUsed, "1000000"},
		{closings.MaterialKindScrap, "2.500"},
		{closings.MaterialKindScrap, "-1.250"},
		{closings.MaterialKindScrap, "0.001"},
	} {
		quantity, err := closings.ParseSignedQuantity(admitted.kind, admitted.text)
		if err != nil || string(quantity) != admitted.text {
			t.Fatalf("the delta %s of a %s line must be admitted: %q %v",
				admitted.text, admitted.kind, quantity, err)
		}
	}
	for _, refused := range []struct {
		kind closings.MaterialKind
		text string
	}{
		// A delta that moved nothing is never published (S3).
		{closings.MaterialKindUsed, "0"},
		{closings.MaterialKindScrap, "0.000"},
		{closings.MaterialKindUsed, "-0"},
		// The scale of the kind is the only one its delta is written in.
		{closings.MaterialKindUsed, "3.5"},
		{closings.MaterialKindUsed, "-3.0"},
		{closings.MaterialKindUsed, "+3"},
		{closings.MaterialKindScrap, "2.5"},
		{closings.MaterialKindScrap, "2"},
		{closings.MaterialKindScrap, "- 2.500"},
		{closings.MaterialKindUsed, " 3"},
		{closings.MaterialKindUsed, ""},
		{closings.MaterialKind("battery"), "3"},
	} {
		if _, err := closings.ParseSignedQuantity(refused.kind, refused.text); err == nil {
			t.Fatalf("the delta %q of a %s line must be refused", refused.text, refused.kind)
		}
	}
	// The journal's fifth kind is the one the accepted correction publishes for each corrected
	// line (S3).
	if closings.CorrectionKindMaterials != "materials" {
		t.Fatalf("the material kind of an effect must be materials: %q", closings.CorrectionKindMaterials)
	}
}
