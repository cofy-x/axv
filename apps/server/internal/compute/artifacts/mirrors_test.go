package artifacts

import (
	"encoding/json"
	"testing"
)

func TestMirrorCatalogRetainsItsOriginalSource(t *testing.T) {
	original := Official()
	a := original.Ubuntu["arm64"]
	config, _ := json.Marshal(map[string]string{a.SHA256: "https://operator.invalid/exact-image"})
	mirrored, err := WithMirrors(original, string(config))
	if err != nil {
		t.Fatal(err)
	}
	if original.Ubuntu["arm64"] != a {
		t.Fatal("mirror selection mutated the original catalog")
	}
	reapplied, err := WithMirrors(mirrored, string(config))
	if err != nil || reapplied.Ubuntu["arm64"].OriginURL != a.URL {
		t.Fatal("reapplying a mirror lost its reviewed original source", err)
	}
}
