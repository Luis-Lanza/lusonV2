package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"luson/api/internal/auth"
	"luson/api/internal/chatarra"
	"luson/api/internal/config"
)

const (
	chatarraPrefixPath          = "/api/chatarra"
	chatarraSalesPath           = chatarraPrefixPath + "/sales"
	chatarraCorrectionsSuffix   = "/corrections"
	chatarraSalePaperSuffix     = "/paper"
	chatarraBalancesPath        = chatarraPrefixPath + "/balances"
	chatarraMaterialsPath       = chatarraPrefixPath + "/materials"
	chatarraIngresosPath        = chatarraPrefixPath + "/ingresos"
	chatarraSaleBodyLimit       = 64 << 10
	chatarraCorrectionBodyLimit = 4 << 10
	chatarraMaxPageSize         = 50
)

var chatarraNumberPattern = regexp.MustCompile(`^CH-[0-9]{6}(-C)?$`)

// Chatarra is the whole warehouse chatarra vertical this constructor mounts: the buyer
// registry (T4) and the sale, correction, balance and ingresos contract (T3). The store
// implements it and rechecks the warehouse administrator gate inside every operation.
type Chatarra interface {
	ChatarraBuyers
	CreateSale(ctx context.Context, actor auth.Identity, in chatarra.SaleInput) (chatarra.Sale, bool, error)
	ListSales(ctx context.Context, actor auth.Identity, q chatarra.SaleQuery) (chatarra.SalePage, error)
	ReadSale(ctx context.Context, actor auth.Identity, id int64) (chatarra.Sale, error)
	ReadSalePaper(ctx context.Context, actor auth.Identity, id int64) (chatarra.SalePaper, error)
	CorrectSale(ctx context.Context, actor auth.Identity, id int64, operationKey, motive string) (chatarra.Sale, bool, error)
	Balances(ctx context.Context, actor auth.Identity, q chatarra.BalanceQuery) (chatarra.BalancePage, error)
	Ingresos(ctx context.Context, actor auth.Identity, q chatarra.IngresoQuery) (chatarra.IngresoPage, error)
}

// NewWithChatarra mounts the whole chatarra vertical (buyers, sales, corrections,
// balances and ingresos) on a handler built by another factory. It owns every path under
// /api/chatarra and forwards every other request unchanged; the older buyer-only
// constructor keeps its exact T4 behavior.
func NewWithChatarra(base http.Handler, service *auth.Service, cfg config.Auth,
	store Chatarra) (http.Handler, error) {
	if base == nil || service == nil || store == nil {
		return nil, chatarra.ErrUnavailable
	}
	parsed, err := config.ParseAuth(config.LocalTrial, cfg.Origin, cfg.Listen, cfg.TLSCert, cfg.TLSKey)
	if err != nil || parsed != cfg {
		return nil, chatarra.ErrUnavailable
	}
	api := &API{service, cfg}
	routes := api.chatarraRoutes(store)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if !chatarraWholePath(r) {
			failure(w, 404, "not_found")
			return
		}
		if chatarraWholeRoute(r.URL.Path) {
			routes.ServeHTTP(w, r)
			return
		}
		base.ServeHTTP(w, r)
	}), nil
}

func chatarraWholeRoute(path string) bool {
	return path == chatarraPrefixPath || strings.HasPrefix(path, chatarraPrefixPath+"/")
}

func chatarraWholePath(r *http.Request) bool {
	p := r.URL.Path
	if !chatarraWholeRoute(p) {
		return true
	}
	if strings.Contains(p, "//") || strings.ContainsAny(p, "\\\x00") {
		return false
	}
	for _, part := range strings.Split(p, "/") {
		if part == "." || part == ".." {
			return false
		}
	}
	return r.URL.EscapedPath() == p
}

func (a *API) chatarraRoutes(store Chatarra) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/chatarra/buyers", a.chatarraBuyersCollection(store))
	mux.HandleFunc("/api/chatarra/buyers/{id}", a.chatarraBuyerItem(store))
	mux.HandleFunc(chatarraSalesPath, a.chatarraSales(store))
	mux.HandleFunc(chatarraSalesPath+"/{id}", a.chatarraSaleDetail(store))
	mux.HandleFunc(chatarraSalesPath+"/{id}"+chatarraCorrectionsSuffix, a.chatarraCorrection(store))
	mux.HandleFunc(chatarraSalesPath+"/{id}"+chatarraSalePaperSuffix, a.chatarraSalePaper(store))
	mux.HandleFunc(chatarraBalancesPath, a.chatarraBalances(store))
	mux.HandleFunc(chatarraMaterialsPath, a.chatarraBalances(store))
	mux.HandleFunc(chatarraIngresosPath, a.chatarraIngresos(store))
	mux.HandleFunc(chatarraPrefixPath, func(w http.ResponseWriter, r *http.Request) {
		failure(w, 404, "not_found")
	})
	mux.HandleFunc(chatarraPrefixPath+"/", func(w http.ResponseWriter, r *http.Request) {
		failure(w, 404, "not_found")
	})
	return mux
}

type chatarraInsufficientScrapDTO struct {
	Error      string `json:"error"`
	MaterialID int64  `json:"material_id"`
}

type chatarraInsufficientUsedDTO struct {
	Error string `json:"error"`
	Model string `json:"model"`
}

// chatarraFailure publishes the domain's own decision and nothing else.
func chatarraFailure(w http.ResponseWriter, err error) {
	var insufficient *chatarra.InsufficientStock
	switch {
	case errors.As(err, &insufficient):
		if insufficient.Kind == "scrap" {
			if insufficient.MaterialID < 1 || insufficient.MaterialID > math.MaxInt16 {
				failure(w, 503, "service_unavailable")
				return
			}
			respond(w, 409, chatarraInsufficientScrapDTO{Error: "insufficient_stock",
				MaterialID: insufficient.MaterialID})
			return
		}
		if insufficient.Kind == "used" && insufficient.Model != "" {
			respond(w, 409, chatarraInsufficientUsedDTO{Error: "insufficient_stock",
				Model: insufficient.Model})
			return
		}
		failure(w, 503, "service_unavailable")
	case errors.Is(err, chatarra.ErrRetryConflict):
		failure(w, 409, "retry_conflict")
	case errors.Is(err, chatarra.ErrAlreadyCorrected):
		failure(w, 409, "already_corrected")
	case errors.Is(err, chatarra.ErrInvalid):
		failure(w, 400, "invalid_request")
	case errors.Is(err, chatarra.ErrForbidden):
		failure(w, 403, "forbidden")
	case errors.Is(err, chatarra.ErrNotFound):
		failure(w, 404, "not_found")
	case errors.Is(err, chatarra.ErrConflict):
		failure(w, 409, "conflict")
	default:
		failure(w, 503, "service_unavailable")
	}
}

func chatarraIdentity(raw string) (int64, error) {
	id, err := canonicalAdjustmentInteger(raw, math.MaxInt64)
	if err != nil {
		return 0, chatarra.ErrInvalid
	}
	return id, nil
}

func chatarraSaleQuery(raw string) (chatarra.SaleQuery, error) {
	query := chatarra.SaleQuery{Page: 1, PageSize: chatarra.DefaultListPageSize}
	values, err := stockAdjustmentQueryValues(raw)
	if err != nil {
		return query, chatarra.ErrInvalid
	}
	for key, value := range values {
		switch key {
		case "page":
			n, err := canonicalAdjustmentInteger(value.raw, chatarra.MaxPage)
			if err != nil {
				return query, chatarra.ErrInvalid
			}
			query.Page = int(n)
		case "page_size":
			n, err := canonicalAdjustmentInteger(value.raw, chatarraMaxPageSize)
			if err != nil {
				return query, chatarra.ErrInvalid
			}
			query.PageSize = int(n)
		default:
			return query, chatarra.ErrInvalid
		}
	}
	if !chatarra.ValidPage(query.Page, query.PageSize) {
		return query, chatarra.ErrInvalid
	}
	return query, nil
}

func chatarraListQuery(raw string, balance bool) (search string, page, pageSize int, err error) {
	page, pageSize = 1, chatarra.DefaultListPageSize
	values, err := stockAdjustmentQueryValues(raw)
	if err != nil {
		return "", 0, 0, chatarra.ErrInvalid
	}
	for key, value := range values {
		switch key {
		case "search":
			if utf8.RuneCountInString(value.decoded) > chatarra.MaxSearch {
				return "", 0, 0, chatarra.ErrInvalid
			}
			search = value.decoded
		case "page":
			n, err := canonicalAdjustmentInteger(value.raw, chatarra.MaxPage)
			if err != nil {
				return "", 0, 0, chatarra.ErrInvalid
			}
			page = int(n)
		case "page_size":
			n, err := canonicalAdjustmentInteger(value.raw, chatarraMaxPageSize)
			if err != nil {
				return "", 0, 0, chatarra.ErrInvalid
			}
			pageSize = int(n)
		default:
			return "", 0, 0, chatarra.ErrInvalid
		}
	}
	if !chatarra.ValidListQuery(search, page, pageSize) {
		return "", 0, 0, chatarra.ErrInvalid
	}
	return search, page, pageSize, nil
}

func chatarraLine(d *json.Decoder, kind string) (map[string]any, error) {
	if !transferDelimiter(d, '{') {
		return nil, chatarra.ErrInvalid
	}
	seen := map[string]bool{}
	values := map[string]any{}
	for d.More() {
		key, err := transferString(d)
		if err != nil || seen[key] {
			return nil, chatarra.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "material_id", "units":
			number, err := canonicalAdjustmentInteger(numberToken(d), math.MaxInt64)
			if err != nil {
				return nil, chatarra.ErrInvalid
			}
			values[key] = number
		case "model", "kg", "price_per_kg", "price_per_unit":
			text, err := transferString(d)
			if err != nil {
				return nil, chatarra.ErrInvalid
			}
			values[key] = text
		default:
			return nil, chatarra.ErrInvalid
		}
	}
	if !transferDelimiter(d, '}') {
		return nil, chatarra.ErrInvalid
	}
	switch kind {
	case "scrap":
		if len(seen) != 3 || !seen["material_id"] || !seen["kg"] || !seen["price_per_kg"] {
			return nil, chatarra.ErrInvalid
		}
	case "used":
		if len(seen) != 3 || !seen["model"] || !seen["units"] || !seen["price_per_unit"] {
			return nil, chatarra.ErrInvalid
		}
	}
	return values, nil
}

func decodeChatarraSale(r *http.Request) (chatarra.SaleInput, error) {
	var in chatarra.SaleInput
	body, err := priceBody(r, chatarraSaleBodyLimit)
	if err != nil {
		return in, chatarra.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	if !transferDelimiter(d, '{') {
		return in, chatarra.ErrInvalid
	}
	seen := map[string]bool{}
	for d.More() {
		key, err := transferString(d)
		if err != nil || seen[key] {
			return chatarra.SaleInput{}, chatarra.ErrInvalid
		}
		seen[key] = true
		switch key {
		case "operation_key":
			in.OperationKey, err = transferString(d)
		case "buyer_id":
			in.BuyerID, err = canonicalAdjustmentInteger(numberToken(d), math.MaxInt64)
		case "scrap_lines":
			if !transferDelimiter(d, '[') {
				return chatarra.SaleInput{}, chatarra.ErrInvalid
			}
			in.ScrapLines = []chatarra.SaleScrapInput{}
			for d.More() {
				if len(in.ScrapLines) >= chatarra.MaxSaleLines {
					return chatarra.SaleInput{}, chatarra.ErrInvalid
				}
				line, err := chatarraLine(d, "scrap")
				if err != nil {
					return chatarra.SaleInput{}, err
				}
				in.ScrapLines = append(in.ScrapLines, chatarra.SaleScrapInput{
					MaterialID: line["material_id"].(int64), Kg: line["kg"].(string),
					PricePerKg: line["price_per_kg"].(string)})
			}
			if !transferDelimiter(d, ']') {
				return chatarra.SaleInput{}, chatarra.ErrInvalid
			}
		case "used_lines":
			if !transferDelimiter(d, '[') {
				return chatarra.SaleInput{}, chatarra.ErrInvalid
			}
			in.UsedLines = []chatarra.SaleUsedInput{}
			for d.More() {
				if len(in.UsedLines) >= chatarra.MaxSaleLines {
					return chatarra.SaleInput{}, chatarra.ErrInvalid
				}
				line, err := chatarraLine(d, "used")
				if err != nil {
					return chatarra.SaleInput{}, err
				}
				in.UsedLines = append(in.UsedLines, chatarra.SaleUsedInput{
					Model: line["model"].(string), Units: line["units"].(int64),
					PricePerUnit: line["price_per_unit"].(string)})
			}
			if !transferDelimiter(d, ']') {
				return chatarra.SaleInput{}, chatarra.ErrInvalid
			}
		default:
			return chatarra.SaleInput{}, chatarra.ErrInvalid
		}
		if err != nil {
			return chatarra.SaleInput{}, chatarra.ErrInvalid
		}
	}
	if !seen["operation_key"] || !seen["buyer_id"] || !transferDelimiter(d, '}') {
		return chatarra.SaleInput{}, chatarra.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return chatarra.SaleInput{}, chatarra.ErrInvalid
	}
	if _, err := chatarra.ValidateSale(in); err != nil {
		return chatarra.SaleInput{}, err
	}
	return in, nil
}

func decodeChatarraCorrection(r *http.Request) (string, string, error) {
	body, err := priceBody(r, chatarraCorrectionBodyLimit)
	if err != nil {
		return "", "", chatarra.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewReader(body))
	d.UseNumber()
	if !transferDelimiter(d, '{') {
		return "", "", chatarra.ErrInvalid
	}
	var key, motive string
	seen := map[string]bool{}
	for d.More() {
		name, err := transferString(d)
		if err != nil || seen[name] {
			return "", "", chatarra.ErrInvalid
		}
		seen[name] = true
		switch name {
		case "operation_key":
			key, err = transferString(d)
		case "motive":
			motive, err = transferString(d)
		default:
			return "", "", chatarra.ErrInvalid
		}
		if err != nil {
			return "", "", chatarra.ErrInvalid
		}
	}
	if !seen["operation_key"] || !seen["motive"] || !transferDelimiter(d, '}') {
		return "", "", chatarra.ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return "", "", chatarra.ErrInvalid
	}
	if _, ok := chatarra.CanonicalMotive(motive); !ok {
		return "", "", chatarra.ErrInvalid
	}
	return key, motive, nil
}

// DTOs.
type chatarraScrapLineDTO struct {
	MaterialID int64  `json:"material_id"`
	Material   string `json:"material"`
	Kg         string `json:"kg"`
	PricePerKg string `json:"price_per_kg"`
	Amount     string `json:"amount"`
}

type chatarraUsedLineDTO struct {
	Model        string `json:"model"`
	Units        int64  `json:"units"`
	PricePerUnit string `json:"price_per_unit"`
	Amount       string `json:"amount"`
}

type chatarraSaleDTO struct {
	ID                int64                  `json:"id"`
	Number            string                 `json:"number"`
	BuyerID           int64                  `json:"buyer_id"`
	BuyerName         string                 `json:"buyer_name"`
	IssuedAt          string                 `json:"issued_at"`
	IssuedByAccountID int64                  `json:"issued_by_account_id"`
	Total             string                 `json:"total"`
	ReversesSaleID    *int64                 `json:"reverses_sale_id"`
	CorrectedBy       *int64                 `json:"corrected_by"`
	Motive            string                 `json:"motive"`
	ScrapLines        []chatarraScrapLineDTO `json:"scrap_lines"`
	UsedLines         []chatarraUsedLineDTO  `json:"used_lines"`
}

func chatarraSaleRecord(sale chatarra.Sale) (chatarraSaleDTO, error) {
	unavailable := func() (chatarraSaleDTO, error) {
		return chatarraSaleDTO{}, chatarra.ErrUnavailable
	}
	if sale.ID < 1 || sale.BuyerID < 1 || sale.BuyerName == "" || sale.IssuedAt.IsZero() ||
		!chatarraNumberPattern.MatchString(sale.Number) || sale.Total == "" ||
		(sale.ReversesSaleID != nil && *sale.ReversesSaleID < 1) ||
		(sale.CorrectedBy != nil && *sale.CorrectedBy < 1) {
		return unavailable()
	}
	scrap := make([]chatarraScrapLineDTO, 0, len(sale.ScrapLines))
	for _, line := range sale.ScrapLines {
		if line.MaterialID < 1 || line.Material == "" || line.Kg == "" ||
			line.PricePerKg == "" || line.Amount == "" {
			return unavailable()
		}
		scrap = append(scrap, chatarraScrapLineDTO{MaterialID: line.MaterialID,
			Material: line.Material, Kg: line.Kg, PricePerKg: line.PricePerKg,
			Amount: line.Amount})
	}
	used := make([]chatarraUsedLineDTO, 0, len(sale.UsedLines))
	for _, line := range sale.UsedLines {
		if line.Model == "" || line.Units == 0 || line.PricePerUnit == "" || line.Amount == "" {
			return unavailable()
		}
		used = append(used, chatarraUsedLineDTO{Model: line.Model, Units: line.Units,
			PricePerUnit: line.PricePerUnit, Amount: line.Amount})
	}
	if len(scrap)+len(used) == 0 {
		return unavailable()
	}
	return chatarraSaleDTO{ID: sale.ID, Number: sale.Number, BuyerID: sale.BuyerID,
		BuyerName: sale.BuyerName, IssuedAt: sale.IssuedAt.UTC().Format(time.RFC3339),
		IssuedByAccountID: sale.IssuedByAccountID, Total: sale.Total,
		ReversesSaleID: sale.ReversesSaleID, CorrectedBy: sale.CorrectedBy,
		Motive: sale.Motive, ScrapLines: scrap, UsedLines: used}, nil
}

type chatarraSaleSummaryDTO struct {
	ID             int64  `json:"id"`
	Number         string `json:"number"`
	BuyerID        int64  `json:"buyer_id"`
	BuyerName      string `json:"buyer_name"`
	IssuedAt       string `json:"issued_at"`
	Total          string `json:"total"`
	ReversesSaleID *int64 `json:"reverses_sale_id"`
	CorrectedBy    *int64 `json:"corrected_by"`
}

type chatarraSalePageDTO struct {
	Page       int                      `json:"page"`
	PageSize   int                      `json:"page_size"`
	TotalSales int64                    `json:"total_sales"`
	Sales      []chatarraSaleSummaryDTO `json:"sales"`
}

func chatarraSalePageRecord(page chatarra.SalePage) (chatarraSalePageDTO, error) {
	if !chatarra.ValidPage(page.Page, page.PageSize) || page.TotalSales < 0 ||
		len(page.Sales) > page.PageSize ||
		(len(page.Sales) > 0 && int64(page.Page-1)*int64(page.PageSize)+
			int64(len(page.Sales)) > page.TotalSales) {
		return chatarraSalePageDTO{}, chatarra.ErrUnavailable
	}
	rows := make([]chatarraSaleSummaryDTO, 0, len(page.Sales))
	for _, summary := range page.Sales {
		if summary.ID < 1 || summary.BuyerID < 1 || summary.BuyerName == "" ||
			summary.IssuedAt.IsZero() || summary.Total == "" ||
			!chatarraNumberPattern.MatchString(summary.Number) {
			return chatarraSalePageDTO{}, chatarra.ErrUnavailable
		}
		rows = append(rows, chatarraSaleSummaryDTO{ID: summary.ID, Number: summary.Number,
			BuyerID: summary.BuyerID, BuyerName: summary.BuyerName,
			IssuedAt: summary.IssuedAt.UTC().Format(time.RFC3339), Total: summary.Total,
			ReversesSaleID: summary.ReversesSaleID, CorrectedBy: summary.CorrectedBy})
	}
	return chatarraSalePageDTO{Page: page.Page, PageSize: page.PageSize,
		TotalSales: page.TotalSales, Sales: rows}, nil
}

type chatarraScrapBalanceDTO struct {
	MaterialID int64  `json:"material_id"`
	Material   string `json:"material"`
	Delivered  string `json:"delivered"`
	Sold       string `json:"sold"`
	Available  string `json:"available"`
}

type chatarraUsedBalanceDTO struct {
	Model          string `json:"model"`
	Delivered      string `json:"delivered"`
	FactoryReturns string `json:"factory_returns"`
	LoansReturned  string `json:"loans_returned"`
	LoansGiven     string `json:"loans_given"`
	Sold           string `json:"sold"`
	Available      string `json:"available"`
}

type chatarraBalanceDTO struct {
	Scrap     []chatarraScrapBalanceDTO `json:"scrap"`
	Used      []chatarraUsedBalanceDTO  `json:"used"`
	Page      int                       `json:"page"`
	PageSize  int                       `json:"page_size"`
	TotalUsed int64                     `json:"total_used"`
}

func chatarraBalanceRecord(page chatarra.BalancePage) (chatarraBalanceDTO, error) {
	if !chatarra.ValidPage(page.Page, page.PageSize) || page.TotalUsed < 0 ||
		len(page.Used) > page.PageSize {
		return chatarraBalanceDTO{}, chatarra.ErrUnavailable
	}
	scrap := make([]chatarraScrapBalanceDTO, 0, len(page.Scrap))
	for _, row := range page.Scrap {
		if row.MaterialID < 1 || row.Material == "" || row.Delivered == "" ||
			row.Sold == "" || row.Available == "" {
			return chatarraBalanceDTO{}, chatarra.ErrUnavailable
		}
		scrap = append(scrap, chatarraScrapBalanceDTO{MaterialID: row.MaterialID,
			Material: row.Material, Delivered: row.Delivered, Sold: row.Sold,
			Available: row.Available})
	}
	used := make([]chatarraUsedBalanceDTO, 0, len(page.Used))
	for _, row := range page.Used {
		if row.Model == "" || row.Delivered == "" || row.FactoryReturns == "" ||
			row.LoansReturned == "" || row.LoansGiven == "" || row.Sold == "" ||
			row.Available == "" {
			return chatarraBalanceDTO{}, chatarra.ErrUnavailable
		}
		used = append(used, chatarraUsedBalanceDTO{Model: row.Model, Delivered: row.Delivered,
			FactoryReturns: row.FactoryReturns, LoansReturned: row.LoansReturned,
			LoansGiven: row.LoansGiven, Sold: row.Sold, Available: row.Available})
	}
	return chatarraBalanceDTO{Scrap: scrap, Used: used, Page: page.Page,
		PageSize: page.PageSize, TotalUsed: page.TotalUsed}, nil
}

type chatarraIngresoScrapDTO struct {
	MaterialID int64  `json:"material_id"`
	Material   string `json:"material"`
	Kg         string `json:"kg"`
}

type chatarraIngresoUsedDTO struct {
	Model string `json:"model"`
	Units int64  `json:"units"`
}

type chatarraIngresoDTO struct {
	ClosingID        int64                     `json:"closing_id"`
	BranchLocationID int                       `json:"branch_location_id"`
	BranchName       string                    `json:"branch_name"`
	CutAt            string                    `json:"cut_at"`
	ClosedAt         string                    `json:"closed_at"`
	Scrap            []chatarraIngresoScrapDTO `json:"scrap"`
	Used             []chatarraIngresoUsedDTO  `json:"used"`
}

type chatarraIngresoPageDTO struct {
	Page          int                  `json:"page"`
	PageSize      int                  `json:"page_size"`
	TotalIngresos int64                `json:"total_ingresos"`
	Ingresos      []chatarraIngresoDTO `json:"ingresos"`
}

func chatarraIngresoPageRecord(page chatarra.IngresoPage) (chatarraIngresoPageDTO, error) {
	if !chatarra.ValidPage(page.Page, page.PageSize) || page.TotalIngresos < 0 ||
		len(page.Ingresos) > page.PageSize {
		return chatarraIngresoPageDTO{}, chatarra.ErrUnavailable
	}
	rows := make([]chatarraIngresoDTO, 0, len(page.Ingresos))
	for _, entry := range page.Ingresos {
		if entry.ClosingID < 1 || entry.BranchLocationID < 2 || entry.BranchName == "" ||
			entry.CutAt.IsZero() || entry.ClosedAt == nil || entry.ClosedAt.IsZero() {
			return chatarraIngresoPageDTO{}, chatarra.ErrUnavailable
		}
		scrap := make([]chatarraIngresoScrapDTO, 0, len(entry.Scrap))
		for _, line := range entry.Scrap {
			if line.MaterialID < 1 || line.Material == "" || line.Kg == "" {
				return chatarraIngresoPageDTO{}, chatarra.ErrUnavailable
			}
			scrap = append(scrap, chatarraIngresoScrapDTO{MaterialID: line.MaterialID,
				Material: line.Material, Kg: line.Kg})
		}
		used := make([]chatarraIngresoUsedDTO, 0, len(entry.Used))
		for _, line := range entry.Used {
			if line.Model == "" || line.Units < 1 {
				return chatarraIngresoPageDTO{}, chatarra.ErrUnavailable
			}
			used = append(used, chatarraIngresoUsedDTO{Model: line.Model, Units: line.Units})
		}
		rows = append(rows, chatarraIngresoDTO{ClosingID: entry.ClosingID,
			BranchLocationID: entry.BranchLocationID, BranchName: entry.BranchName,
			CutAt:    entry.CutAt.UTC().Format(time.RFC3339),
			ClosedAt: entry.ClosedAt.UTC().Format(time.RFC3339), Scrap: scrap, Used: used})
	}
	return chatarraIngresoPageDTO{Page: page.Page, PageSize: page.PageSize,
		TotalIngresos: page.TotalIngresos, Ingresos: rows}, nil
}

// Handlers.
func (a *API) chatarraSales(store Chatarra) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.chatarraBuyerAdmin(w, r, store)
		if !ok {
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodPost {
			w.Header().Set("Allow", "GET, POST")
			failure(w, 405, "method_not_allowed")
			return
		}
		if r.Method == http.MethodGet {
			if r.URL.RawQuery == "" && r.URL.ForceQuery {
				failure(w, 400, "invalid_request")
				return
			}
			query, err := chatarraSaleQuery(r.URL.RawQuery)
			if err != nil {
				chatarraFailure(w, err)
				return
			}
			page, err := store.ListSales(r.Context(), actor, query)
			if err != nil {
				chatarraFailure(w, err)
				return
			}
			record, err := chatarraSalePageRecord(page)
			if err != nil {
				chatarraFailure(w, err)
				return
			}
			respond(w, 200, record)
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		if !a.GuardMutation(w, r) {
			return
		}
		in, err := decodeChatarraSale(r)
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		sale, replayed, err := store.CreateSale(r.Context(), actor, in)
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		record, err := chatarraSaleRecord(sale)
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		status := 201
		if replayed {
			status = 200
		}
		respond(w, status, record)
	}
}

func (a *API) chatarraSaleDetail(store Chatarra) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.chatarraBuyerAdmin(w, r, store)
		if !ok {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			failure(w, 405, "method_not_allowed")
			return
		}
		id, err := chatarraIdentity(r.PathValue("id"))
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		sale, err := store.ReadSale(r.Context(), actor, id)
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		record, err := chatarraSaleRecord(sale)
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

// chatarraSalePaperFilename is the stable download name of one CH paper: the warehouse's own
// number, ASCII only, so two documents never share a file and a client saves the sheet it is
// looking at.
func chatarraSalePaperFilename(number string) (string, bool) {
	if !chatarraNumberPattern.MatchString(number) {
		return "", false
	}
	return "venta-chatarra-" + number + ".pdf", true
}

// chatarraSalePaper serves the rendered Carta of one CH sale or negative counter-document as
// a download named after its own number (S6, S8). A failed render is service_unavailable:
// the paper is either the whole document or nothing.
func (a *API) chatarraSalePaper(store Chatarra) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.chatarraBuyerAdmin(w, r, store)
		if !ok {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			failure(w, 405, "method_not_allowed")
			return
		}
		id, err := chatarraIdentity(r.PathValue("id"))
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		document, err := store.ReadSalePaper(r.Context(), actor, id)
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		filename, ok := chatarraSalePaperFilename(document.Sale.Number)
		if !ok {
			failure(w, 503, "service_unavailable")
			return
		}
		pdf, err := chatarra.RenderSalePaper(document)
		if err != nil {
			failure(w, 503, "service_unavailable")
			return
		}
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
		w.Header().Set("Content-Length", strconv.Itoa(len(pdf)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(pdf)
	}
}

func (a *API) chatarraCorrection(store Chatarra) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.chatarraBuyerAdmin(w, r, store)
		if !ok {
			return
		}
		if r.URL.RawQuery != "" || r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			failure(w, 405, "method_not_allowed")
			return
		}
		id, err := chatarraIdentity(r.PathValue("id"))
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		if !a.GuardMutation(w, r) {
			return
		}
		key, motive, err := decodeChatarraCorrection(r)
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		sale, replayed, err := store.CorrectSale(r.Context(), actor, id, key, motive)
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		record, err := chatarraSaleRecord(sale)
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		status := 201
		if replayed {
			status = 200
		}
		respond(w, status, record)
	}
}

func (a *API) chatarraBalances(store Chatarra) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.chatarraBuyerAdmin(w, r, store)
		if !ok {
			return
		}
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			failure(w, 405, "method_not_allowed")
			return
		}
		if r.URL.RawQuery == "" && r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		search, page, pageSize, err := chatarraListQuery(r.URL.RawQuery, true)
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		result, err := store.Balances(r.Context(), actor, chatarra.BalanceQuery{
			Search: search, Page: page, PageSize: pageSize})
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		record, err := chatarraBalanceRecord(result)
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}

func (a *API) chatarraIngresos(store Chatarra) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		actor, ok := a.chatarraBuyerAdmin(w, r, store)
		if !ok {
			return
		}
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			failure(w, 405, "method_not_allowed")
			return
		}
		if r.URL.RawQuery == "" && r.URL.ForceQuery {
			failure(w, 400, "invalid_request")
			return
		}
		search, page, pageSize, err := chatarraListQuery(r.URL.RawQuery, false)
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		result, err := store.Ingresos(r.Context(), actor, chatarra.IngresoQuery{
			Search: search, Page: page, PageSize: pageSize})
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		record, err := chatarraIngresoPageRecord(result)
		if err != nil {
			chatarraFailure(w, err)
			return
		}
		respond(w, 200, record)
	}
}
