package warranty_test

import (
	"fmt"
	"testing"

	"luson/api/internal/warranty"
)

// TestMeasureProbe prints the page counts of the current geometry, so the fixtures of the pinned
// pagination tests are measured instead of guessed.
func TestMeasureProbe(t *testing.T) {
	for lines := 1; lines <= 200; lines++ {
		doc := linesDocument(lines)
		data := renderOK(t, doc)
		fmt.Printf("rows=%3d pages=%d\n", lines, pageCount(data))
	}
	for _, payments := range []int{1, 2, 3, 4} {
		for lines := 8; lines <= 20; lines++ {
			doc := linesDocument(lines)
			doc.Payments = doc.Payments[:0]
			for i := 0; i < payments; i++ {
				doc.Payments = append(doc.Payments, paymentOf(i))
			}
			data := renderOK(t, doc)
			fmt.Printf("payments=%d rows=%3d pages=%d\n", payments, lines, pageCount(data))
		}
	}
}

// paymentOf is one payment of the measure probe, four methods deep.
func paymentOf(index int) warranty.Payment {
	return []warranty.Payment{
		{Method: "cash", Amount: "100.00"},
		{Method: "card", Amount: "200.00"},
		{Method: "transfer", Amount: "300.00"},
		{Method: "qr", Amount: "400.00"},
	}[index]
}
