package image

import (
	"regexp"
	"strconv"
)

var releaseVersion = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-guest\.(0|[1-9][0-9]*)$`)

// ParseReleaseVersion supplies the numeric order for official Guest tags.
func ParseReleaseVersion(version string) ([4]uint64, bool) {
	var result [4]uint64
	fields := releaseVersion.FindStringSubmatch(version)
	if fields == nil {
		return result, false
	}
	for i := range result {
		var err error
		result[i], err = strconv.ParseUint(fields[i+1], 10, 64)
		if err != nil {
			return [4]uint64{}, false
		}
	}
	return result, true
}
