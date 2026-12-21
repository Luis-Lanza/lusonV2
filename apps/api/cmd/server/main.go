// Command server serves compiled public assets and the authentication/inventory API.
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"luson/api/internal/auth"
	"luson/api/internal/catalogadmin"
	"luson/api/internal/chatarra"
	"luson/api/internal/closings"
	"luson/api/internal/config"
	"luson/api/internal/httpapi"
	"luson/api/internal/inventory"
	"luson/api/internal/ledger"
	"luson/api/internal/otherproducts"
	"luson/api/internal/pricing"
	"luson/api/internal/proformas"
	"luson/api/internal/purchases"
	"luson/api/internal/realtime"
	"luson/api/internal/sales"
	"luson/api/internal/stockadjustments"
	"luson/api/internal/stockentries"
	"luson/api/internal/suppliers"
	"luson/api/internal/transfers"
	"luson/api/internal/warrantycase"
	"luson/api/internal/webui"
	"luson/api/internal/wholesale"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func run() (result error) {
	// A scratch image has no shell or HTTP client, so the container probe is this
	// same binary: one subcommand, no new configuration knob.
	if len(os.Args) == 2 && os.Args[1] == "healthcheck" {
		return healthcheck()
	}
	if len(os.Args) != 1 {
		return errors.New("arguments are not accepted")
	}
	cfg, err := config.LoadEnv()
	if err != nil {
		// The loader's own text travels: it is fixed and sanitized, and the one
		// refusal that names a field (a production URL without an explicit sslmode)
		// is only useful if the operator reads it. Nothing here was opened yet.
		return err
	}
	// The startup budget is read where a bad value still costs nothing: before TLS
	// is loaded, before any listener exists and before the database is touched. An
	// unreadable budget is refused here, never discovered mid-migration.
	budget, err := config.LoadStartupBudget()
	if err != nil {
		return err
	}
	httpCfg, err := config.ParseAuth(cfg.Profile, os.Getenv("LUSON_ORIGIN"), os.Getenv("LUSON_LISTEN"), os.Getenv("LUSON_TLS_CERT"), os.Getenv("LUSON_TLS_KEY"))
	if err != nil {
		return err
	}
	tlsCfg, err := loadTLS(httpCfg)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ctx, cancelLifetime := context.WithCancel(ctx)
	defer cancelLifetime()
	startup, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	// The budget owns only the startup steps that need PostgreSQL. Its cost grows
	// with the pending migrations, and its exhaustion is reported by stage; every
	// later phase runs on the process lifetime, not on a startup deadline.
	pool, err := startDatabase(startup, cfg.DatabaseURL, cfg.Profile, budget)
	if err != nil {
		return err
	}
	defer pool.Close()
	service, err := auth.New(pool, nil)
	if err != nil {
		return errors.New("authentication initialization failed")
	}
	broker, err := realtime.New(pool)
	if err != nil {
		return errors.New("realtime initialization failed")
	}
	started := make(chan error, 1)
	startJoined := false
	var server *http.Server
	// Installed before startup: cancellation/joins precede pool.Close on every
	// error and termination path. No startup deadline owns the broker lifetime.
	defer func() {
		cancelLifetime()
		shutdown, finish := context.WithTimeout(context.Background(), 6*time.Second)
		defer finish()
		if broker.Shutdown(shutdown) != nil {
			result = errors.New("realtime shutdown failed")
		}
		if !startJoined {
			select {
			case <-started:
			case <-shutdown.Done():
				result = errors.New("realtime startup join failed")
			}
		}
		if server != nil && server.Shutdown(shutdown) != nil {
			result = errors.New("HTTP shutdown failed")
		}
	}()
	go func() { started <- broker.Start(ctx) }()
	ready, finishReady := context.WithTimeout(ctx, 10*time.Second)
	select {
	case err = <-started:
		startJoined = true
		finishReady()
		if err != nil {
			return errors.New("realtime startup failed")
		}
	case <-ready.Done():
		finishReady()
		return errors.New("realtime startup unavailable")
	}
	api, err := httpapi.NewWithStockEntries(service, httpCfg, inventory.New(pool), transfers.New(pool), stockentries.New(pool), broker, stockadjustments.New(pool))
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The health probe mounts beside the auth contract: it needs no session, it
	// owns only its own path, every composed surface keeps its exact behavior, and
	// the answer comes from the database ping alone.
	api, err = httpapi.NewWithHealth(api, pool)
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The branch price list mounts on the composed API, so the stock entry factory
	// keeps its own constructor and every route it owns keeps its exact behavior.
	api, err = httpapi.NewWithBranchPrices(api, service, httpCfg, pricing.New(pool))
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The branch point of sale mounts on the composed API right after the price list, so
	// both factories keep their own contract and every route they own keeps its behavior.
	api, err = httpapi.NewWithSales(api, service, httpCfg, sales.New(pool))
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The quote document mounts beside the point of sale: it is the other printable
	// document of a branch, it owns only its own path, and it moves nothing the sale
	// moves -- no stock, no cash, no metrics and no closing.
	api, err = httpapi.NewWithProformas(api, service, httpCfg, proformas.New(pool))
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The warehouse catalog administrator mounts last, so the battery contract owns
	// only its own path and every other composed surface keeps its exact behavior.
	api, err = httpapi.NewWithCatalogAdmin(api, service, httpCfg, catalogadmin.New(pool, service))
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The other-product catalog mounts beside the battery contract on the same
	// authority: it owns only its own path, and every composed surface keeps its
	// exact behavior.
	api, err = httpapi.NewWithOtherProducts(api, service, httpCfg, otherproducts.New(pool, service))
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The branch purchase ledger mounts last: it is the only money-out document, it
	// owns only its own path, and every composed surface keeps its exact behavior.
	purchaseStore := purchases.New(pool)
	api, err = httpapi.NewWithPurchases(api, service, httpCfg, purchaseStore)
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The branch account settlement mounts on top of every document it settles: it owns
	// only its own path, and the store it is given is the one the whole vertical uses.
	closingStore := closings.New(pool)
	api, err = httpapi.NewWithClosings(api, service, httpCfg, closingStore)
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The branch metrics mount after the settlement: the read projects a period of the two
	// stores the vertical already uses, it owns only its own path, and every composed surface
	// keeps its exact behavior.
	api, err = httpapi.NewWithMetrics(api, service, httpCfg, purchaseStore, closingStore)
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The warehouse supplier administration mounts last: it owns only its own path, it is
	// the only surface that writes a supplier and its offer set, and every composed surface
	// keeps its exact behavior.
	api, err = httpapi.NewWithSuppliers(api, service, httpCfg, suppliers.New(pool))
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The warranty case mounts after every document it reads and writes: it owns only its
	// own path, and its two stock writes cross the boundary a case keeps between the shelf
	// and its custody.
	api, err = httpapi.NewWithWarrantyCases(api, service, httpCfg, warrantycase.New(pool))
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The warehouse administrator's ledger mounts last: it reads every branch in one chronological list,
	// it owns only its own path, and every composed surface keeps its exact behavior.
	api, err = httpapi.NewWithLedger(api, service, httpCfg, ledger.New(pool))
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The warehouse's dispatch audit mounts after the ledger, on the same permission: it reads every
	// transfer of every branch in one list, it owns only its own path, and it writes nothing at all.
	api, err = httpapi.NewWithWarehouseTransfers(api, service, httpCfg, transfers.New(pool))
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The warehouse's customer book mounts next: it owns only its own prefix, it is the
	// only surface that writes a business, and every composed surface keeps its exact
	// behavior.
	wholesaleStore := wholesale.New(pool)
	api, err = httpapi.NewWithBusinesses(api, service, httpCfg, wholesaleStore)
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The wholesale sale mounts last: the same vertical's own document, beside the book it
	// names and never inside a branch surface. It owns only its own prefix and writes no
	// branch's cash, closing or ledger (S1, S12).
	api, err = httpapi.NewWithWholesaleSales(api, service, httpCfg, wholesaleStore)
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The warehouse chatarra vertical mounts after the wholesale documents: it owns the
	// whole /api/chatarra prefix (buyers, CH sales and counter-documents, balances and
	// ingresos), writes no branch cash, closing or ledger, and every composed surface
	// keeps its exact behavior.
	api, err = httpapi.NewWithChatarra(api, service, httpCfg, chatarra.New(pool))
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The global low stock threshold pair mounts after it: one number per class, the same at
	// every location, and it owns only its own path.
	api, err = httpapi.NewWithLowStockSettings(api, service, httpCfg, inventory.New(pool))
	if err != nil {
		return errors.New("API initialization failed")
	}
	// The panel's low stock counter mounts beside the pair it is judged against: it answers the
	// assigned location of the session and names no location at all, and it owns only its own path.
	api, err = httpapi.NewWithLowStockCount(api, service, httpCfg, inventory.New(pool))
	if err != nil {
		return errors.New("API initialization failed")
	}
	handler, err := webui.New(os.Getenv("LUSON_WEB_DIR"), api)
	if err != nil {
		return errors.New("invalid public asset directory")
	}
	// An instrument, not a feature: the server records one line per request, and nothing the request
	// carried, only when it is asked to. It is wired here so the record covers the API and the assets
	// the same way, and it stays off unless someone is diagnosing. See internal/httpapi/requestlog.go.
	if os.Getenv("LUSON_REQUEST_LOG") != "" {
		handler = httpapi.RequestLog(os.Stderr, handler)
	}
	server = &http.Server{Addr: httpCfg.Listen, Handler: handler, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 8192, TLSConfig: tlsCfg}
	listener, err := net.Listen("tcp", httpCfg.Listen)
	if err != nil {
		return errors.New("listener unavailable")
	}
	return serve(ctx, server, listener)
}

func loadTLS(cfg config.Auth) (*tls.Config, error) {
	if !cfg.Secure {
		return nil, nil
	}
	pair, err := tls.LoadX509KeyPair(cfg.TLSCert, cfg.TLSKey)
	if err != nil {
		return nil, errors.New("usable TLS certificate and key required")
	}
	return &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{pair}}, nil
}

// Shared runtime transport path permits testing with an owned ephemeral listener.
func serve(ctx context.Context, server *http.Server, listener net.Listener) error {
	if server.TLSConfig != nil {
		listener = tls.NewListener(listener, server.TLSConfig)
	}
	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			shutdown, release := context.WithTimeout(context.Background(), 5*time.Second)
			defer release()
			_ = server.Shutdown(shutdown)
		case <-done:
		}
	}()
	err := server.Serve(listener)
	close(done)
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		return errors.New("HTTP server stopped unexpectedly")
	}
	return nil
}
func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
