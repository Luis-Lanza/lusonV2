package main

import (
	"os"
	"testing"

	"luson/api/internal/catalog"
)

func TestLoadBootstrapBeforeTTY(t *testing.T) {
	old := os.Args
	os.Args = []string{"bootstrap-accounts"}
	defer func() { os.Args = old }()
	t.Setenv("LUSON_DATABASE_URL", "postgres://test:fixture-only@127.0.0.1:1/test")
	t.Setenv("LUSON_DATABASE_URL_FILE", "")
	t.Setenv("LUSON_PROFILE", "local-trial")
	if err := run(); err == nil || err.Error() != "invalid database configuration" {
		t.Fatal("duplicate providers must fail before private terminal access")
	}
}

func TestTrialLocationsProvisionsTheFirstThreePlaces(t *testing.T) {
	locations, err := catalog.LoadLocations()
	if err != nil {
		t.Fatal(err)
	}
	trial, err := trialLocations(locations)
	if err != nil {
		t.Fatalf("the versioned seven places must select three trial accounts: %v", err)
	}
	if len(trial) != 3 {
		t.Fatalf("selected %d trial locations, want 3", len(trial))
	}
	for i, location := range trial {
		if location.ID != i+1 {
			t.Fatalf("trial account %d is location %d (%s)", i+1, location.ID, location.Name)
		}
	}
	if trial[0].Name != "Almacén" || trial[1].Name != "SUC 1" || trial[2].Name != "SUC 2" {
		t.Fatalf("trial locations are not the warehouse and first two branches: %+v", trial)
	}
	for _, malformed := range [][]catalog.Location{
		{{ID: 1, Name: "Almacén"}, {ID: 2, Name: "SUC 1"}},
		{{ID: 2, Name: "SUC 1"}, {ID: 1, Name: "Almacén"}, {ID: 3, Name: "SUC 2"}},
		{{ID: 1, Name: "Almacén"}, {ID: 2, Name: "SUC 1"}, {ID: 4, Name: "SUC 3"}},
	} {
		if _, err := trialLocations(malformed); err == nil {
			t.Fatalf("accepted incomplete trial locations: %+v", malformed)
		}
	}
}
