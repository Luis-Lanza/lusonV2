package catalog

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"

	"luson/api/fixtures"
)

// StaffOperator is one branch account of a first installation. The username is the
// account identifier; the display name and the branch come from the workbook sheet
// `INFORMACION DE SUCURSALES`.
type StaffOperator struct {
	LocationID  int    `json:"location_id"`
	Branch      string `json:"branch"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
}

// StaffCommission is one branch's configured commission percentage. The source
// column `PAGO` states the sheet text, and the rate is the canonical two-decimal
// percentage that text means.
type StaffCommission struct {
	BranchLocationID      int    `json:"branch_location_id"`
	Branch                string `json:"branch"`
	SourcePago            string `json:"source_pago"`
	CommissionRatePercent string `json:"commission_rate_percent"`
}

// Staff is the versioned staff and commission fixture of a first installation:
// six branch operators, six commission rates and the warehouse manager name,
// with provenance from the real workbook.
type Staff struct {
	SourceSHA        string            `json:"source_sha256"`
	Sheet            string            `json:"sheet"`
	WarehouseManager string            `json:"warehouse_manager"`
	Operators        []StaffOperator   `json:"operators"`
	Commissions      []StaffCommission `json:"commissions"`
}

const (
	staffSheet           = "INFORMACION DE SUCURSALES"
	warehouseManager     = "ARIEL COSON"
	staffOperatorCount   = 6
	staffCommissionCount = 6
)

var (
	staffUsernamePattern = regexp.MustCompile(`^[a-zA-Z0-9_.-]{3,64}$`)
	staffRatePattern     = regexp.MustCompile(`^(0|[1-9][0-9]{0,2})\.[0-9]{2}$`)
)

func expectedStaffOperators() []StaffOperator {
	return []StaffOperator{
		{LocationID: 2, Branch: "SUC 1", Username: "rodrigo.fernandez", DisplayName: "RODRIGO FERNANDEZ"},
		{LocationID: 3, Branch: "SUC 2", Username: "rodrigo.castro", DisplayName: "RODRIGO CASTRO"},
		{LocationID: 4, Branch: "SUC 3", Username: "romel.gallardo", DisplayName: "ROMEL GALLARDO"},
		{LocationID: 5, Branch: "SUC 4", Username: "sebastian.velasquez", DisplayName: "SEBASTIAN VELASQUEZ"},
		{LocationID: 6, Branch: "SUC 5", Username: "oriel.cardozo", DisplayName: "ORIEL CARDOZO"},
		{LocationID: 7, Branch: "SUC 6", Username: "fernando.tola", DisplayName: "FERNANDO TOLA"},
	}
}

func expectedStaffCommissions() []StaffCommission {
	return []StaffCommission{
		{BranchLocationID: 2, Branch: "SUC 1", SourcePago: "Sueldo fijo", CommissionRatePercent: "0.00"},
		{BranchLocationID: 3, Branch: "SUC 2", SourcePago: "4.5%", CommissionRatePercent: "4.50"},
		{BranchLocationID: 4, Branch: "SUC 3", SourcePago: "Sueldo fijo + 3%", CommissionRatePercent: "3.00"},
		{BranchLocationID: 5, Branch: "SUC 4", SourcePago: "Sueldo fijo", CommissionRatePercent: "0.00"},
		{BranchLocationID: 6, Branch: "SUC 5", SourcePago: "Sueldo fijo + 3%", CommissionRatePercent: "3.00"},
		{BranchLocationID: 7, Branch: "SUC 6", SourcePago: "Sueldo fijo + 3%", CommissionRatePercent: "3.00"},
	}
}

// LoadStaff reads the embedded, versioned staff and commission file.
func LoadStaff() (Staff, error) { return DecodeStaff(fixtures.Staff) }

// DecodeStaff validates a staff and commission file before any database work: the
// source SHA and sheet, the warehouse manager, exactly six operators on branches
// 2..7 with valid unique usernames and exact display names, and exactly six
// canonical two-decimal rates on branches 2..7 matching the source column PAGO.
func DecodeStaff(data []byte) (Staff, error) {
	var staff Staff
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&staff); err != nil {
		return staff, fmt.Errorf("invalid staff: %w", err)
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return staff, errors.New("trailing staff content")
	}
	if err := validateStaff(staff); err != nil {
		return staff, err
	}
	return staff, nil
}

func validateStaff(staff Staff) error {
	if staff.SourceSHA != SourceSHA || staff.Sheet != staffSheet || staff.WarehouseManager != warehouseManager {
		return errors.New("invalid staff provenance or warehouse manager")
	}
	wantOperators := expectedStaffOperators()
	if len(staff.Operators) != staffOperatorCount || len(wantOperators) != staffOperatorCount {
		return errors.New("invalid staff operator count")
	}
	usernames := map[string]bool{}
	for i, operator := range staff.Operators {
		want := wantOperators[i]
		if operator.LocationID < 2 || operator.LocationID > 7 || operator.LocationID != want.LocationID {
			return errors.New("invalid staff operator location")
		}
		if operator.Branch != want.Branch || operator.Username != want.Username || operator.DisplayName != want.DisplayName {
			return errors.New("invalid staff operator identity")
		}
		if !staffUsernamePattern.MatchString(operator.Username) {
			return errors.New("invalid staff username")
		}
		if usernames[operator.Username] {
			return errors.New("duplicate staff username")
		}
		usernames[operator.Username] = true
	}
	wantCommissions := expectedStaffCommissions()
	if len(staff.Commissions) != staffCommissionCount || len(wantCommissions) != staffCommissionCount {
		return errors.New("invalid staff commission count")
	}
	for i, commission := range staff.Commissions {
		want := wantCommissions[i]
		if commission.BranchLocationID < 2 || commission.BranchLocationID > 7 || commission.BranchLocationID != want.BranchLocationID {
			return errors.New("invalid staff commission branch")
		}
		if commission.Branch != want.Branch || commission.SourcePago != want.SourcePago ||
			commission.CommissionRatePercent != want.CommissionRatePercent {
			return errors.New("invalid staff commission identity or rate")
		}
		if !staffRatePattern.MatchString(commission.CommissionRatePercent) {
			return errors.New("invalid staff commission rate format")
		}
		whole, fraction, _ := strings.Cut(commission.CommissionRatePercent, ".")
		integral, err := strconv.Atoi(whole)
		if err != nil {
			return errors.New("invalid staff commission rate")
		}
		fractional, err := strconv.Atoi(fraction)
		if err != nil {
			return errors.New("invalid staff commission rate")
		}
		hundredths := integral*100 + fractional
		if hundredths < 0 || hundredths > 10000 {
			return errors.New("invalid staff commission rate range")
		}
	}
	return nil
}
