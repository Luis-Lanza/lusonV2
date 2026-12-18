package sales

import "testing"

// TestValidPagePageSizes pins the page sizes of the read contract: 100 is admitted
// additively beside 10, 25 and 50, and every other size stays refused.
func TestValidPagePageSizes(t *testing.T) {
	for _, size := range []int{10, 25, 50, 100} {
		if !ValidPage(1, size) {
			t.Fatalf("page size %d must be admitted", size)
		}
	}
	for _, size := range []int{-1, 0, 1, 9, 15, 20, 49, 51, 99, 101, 200} {
		if ValidPage(1, size) {
			t.Fatalf("page size %d must be refused", size)
		}
	}
	if ValidPage(0, 10) || ValidPage(MaxPage+1, 10) {
		t.Fatal("the page bounds must stay unchanged")
	}
}
