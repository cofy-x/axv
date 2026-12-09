// Package compute contains Ubuntu 24.04 package source validation and script
// configuration shared by offline image builders and per-VM maintenance.
package compute

import (
	_ "embed"
	"fmt"
)

//go:embed ubuntu_configure.sh
var UbuntuSourcesScript string

func ValidateUbuntuSources(source string) error {
	if source != "official" && source != "aliyun" {
		return fmt.Errorf("package source must be official or aliyun")
	}
	return nil
}
