package appcmd

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/app/launch"
	"github.com/cofy-x/axv/apps/server/internal/apps"
)

type catalogResponse struct {
	StoreID string        `json:"storeId"`
	Apps    []apps.Record `json:"apps"`
}

type inspectResponse struct {
	Summary  apps.BundleSummary `json:"summary"`
	Existing *apps.Record       `json:"existing,omitempty"`
}

type appRecordResponse struct {
	App apps.Record `json:"app"`
}

type desktopClient struct {
	base string
	http *http.Client
}

func connectDesktop(ctx context.Context, home string) (*desktopClient, error) {
	state, err := launch.ReadState(home)
	if os.IsNotExist(err) {
		return nil, fmt.Errorf("AXV desktop is not running; start it with `axv` or `axv daemon start`")
	}
	if err != nil {
		return nil, err
	}
	if err := launch.Verify(ctx, state); err != nil {
		return nil, fmt.Errorf("AXV desktop is unavailable (%w); start or restart it with `axv daemon start`", err)
	}
	base, err := launch.LocalDesktopURL(state.URL)
	if err != nil {
		return nil, err
	}
	return &desktopClient{
		base: base,
		http: &http.Client{
			Timeout:   30 * time.Second,
			Transport: &http.Transport{Proxy: nil},
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}, nil
}

func (c *desktopClient) Close() {
	if c != nil && c.http != nil {
		c.http.CloseIdleConnections()
	}
}

func (c *desktopClient) do(ctx context.Context, method, path string, body []byte, headers map[string]string, out any) error {
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, reader)
	if err != nil {
		return err
	}
	if method != http.MethodGet && method != http.MethodHead {
		req.Header.Set("Origin", c.base)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20+1))
	if err != nil {
		return err
	}
	if len(raw) > 4<<20 {
		return fmt.Errorf("desktop response exceeds 4 MiB")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var problem struct {
			Error string `json:"error"`
			Code  string `json:"code"`
		}
		if json.Unmarshal(raw, &problem) == nil && problem.Error != "" {
			return fmt.Errorf("%s", problem.Error)
		}
		return fmt.Errorf("desktop returned HTTP %d", resp.StatusCode)
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("invalid desktop response: %w", err)
		}
	}
	return nil
}

func (c *desktopClient) Catalog(ctx context.Context) (catalogResponse, error) {
	var res catalogResponse
	err := c.do(ctx, http.MethodGet, "/api/apps", nil, nil, &res)
	return res, err
}

func (c *desktopClient) Inspect(ctx context.Context, storeID string, zipBytes []byte) (inspectResponse, error) {
	var res inspectResponse
	err := c.do(ctx, http.MethodPost, "/api/apps/inspect", zipBytes, map[string]string{
		apps.StoreHeader: storeID,
		"Content-Type":   "application/zip",
	}, &res)
	return res, err
}

func (c *desktopClient) Install(ctx context.Context, storeID string, zipBytes []byte, grants apps.Capabilities, expectedGen *int64, devReload bool) (apps.Record, error) {
	encodedGrants, err := json.Marshal(grants)
	if err != nil {
		return apps.Record{}, err
	}
	headers := map[string]string{
		apps.StoreHeader:  storeID,
		"Content-Type":    "application/zip",
		apps.GrantsHeader: string(encodedGrants),
	}
	if expectedGen != nil {
		headers[apps.ExpectedGenerationHeader] = strconv.FormatInt(*expectedGen, 10)
	}
	if devReload {
		headers[apps.DevReloadHeader] = "1"
	}
	var res appRecordResponse
	if err := c.do(ctx, http.MethodPost, "/api/apps/install", zipBytes, headers, &res); err != nil {
		return apps.Record{}, err
	}
	return res.App, nil
}

func (c *desktopClient) UpsertService(ctx context.Context, storeID string, input apps.UpsertServiceInput) (apps.Record, error) {
	encoded, err := json.Marshal(input)
	if err != nil {
		return apps.Record{}, err
	}
	var res appRecordResponse
	if err := c.do(ctx, http.MethodPost, "/api/apps/services", encoded, map[string]string{
		apps.StoreHeader: storeID,
		"Content-Type":   "application/json",
	}, &res); err != nil {
		return apps.Record{}, err
	}
	return res.App, nil
}

func (c *desktopClient) Update(ctx context.Context, storeID, id string, expectedGen int64, enabled *bool, grants *apps.Capabilities) (apps.Record, error) {
	payload := map[string]any{"expectedGeneration": expectedGen}
	if enabled != nil {
		payload["enabled"] = *enabled
	}
	if grants != nil {
		payload["grants"] = grants
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return apps.Record{}, err
	}
	var res appRecordResponse
	if err := c.do(ctx, http.MethodPut, "/api/apps/"+url.PathEscape(id), encoded, map[string]string{
		apps.StoreHeader: storeID,
		"Content-Type":   "application/json",
	}, &res); err != nil {
		return apps.Record{}, err
	}
	return res.App, nil
}

func (c *desktopClient) Uninstall(ctx context.Context, storeID, id string, gen int64) (apps.Record, error) {
	var res appRecordResponse
	path := fmt.Sprintf("/api/apps/%s?generation=%d", url.PathEscape(id), gen)
	if err := c.do(ctx, http.MethodDelete, path, nil, map[string]string{
		apps.StoreHeader: storeID,
	}, &res); err != nil {
		return apps.Record{}, err
	}
	return res.App, nil
}

func (c *desktopClient) PurgeData(ctx context.Context, storeID, id string, gen int64) (apps.Record, error) {
	var res appRecordResponse
	path := fmt.Sprintf("/api/apps/%s/data?generation=%d", url.PathEscape(id), gen)
	if err := c.do(ctx, http.MethodDelete, path, nil, map[string]string{
		apps.StoreHeader: storeID,
	}, &res); err != nil {
		return apps.Record{}, err
	}
	return res.App, nil
}
