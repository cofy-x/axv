package projectfs

import (
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"os"
	"strings"
	"unicode"
	"unicode/utf8"
)

type Error struct {
	Status int
	Code   string
	Text   string
}

func (e *Error) Error() string { return e.Text }

func Problem(status int, code, text string) error {
	return &Error{Status: status, Code: code, Text: text}
}

func Relative(value string, allowRoot bool) (string, error) {
	if value == "" && allowRoot {
		return ".", nil
	}
	if value == "." || len(value) > 4096 || !utf8.ValidString(value) || strings.ContainsAny(value, "\\\x00") || !fs.ValidPath(value) || strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return "", Problem(400, "invalid_path", "Use a canonical relative project path.")
	}
	for _, part := range strings.Split(value, "/") {
		if part == ".axv" || strings.HasPrefix(part, ".axv-") {
			return "", Problem(400, "invalid_path", "AXV internal paths are reserved.")
		}
	}
	return value, nil
}

func Digest(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func Text(data []byte) bool {
	return utf8.Valid(data) && strings.IndexFunc(string(data), func(r rune) bool {
		return unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t' && r != '\f'
	}) < 0
}

func Directory(root *os.Root, name string) (*os.Root, fs.FileInfo, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, nil, err
	}
	if !info.IsDir() {
		return nil, nil, Problem(400, "invalid_directory", "Choose an existing directory; symbolic links are not project roots or selected directories.")
	}
	dir, err := root.OpenRoot(name)
	if err != nil {
		return nil, nil, err
	}
	opened, err := dir.Stat(".")
	if err != nil || !os.SameFile(info, opened) {
		dir.Close()
		return nil, nil, Problem(409, "project_changed", "The project directory changed while it was opened.")
	}
	return dir, opened, nil
}

func Regular(root *os.Root, name string) (*os.File, fs.FileInfo, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, nil, Problem(400, "not_file", "Choose a regular project file; symbolic links and special files cannot be opened.")
	}
	file, err := FileOpen(root, name)
	if err != nil {
		return nil, nil, err
	}
	opened, err := file.Stat()
	if err != nil || !opened.Mode().IsRegular() || !os.SameFile(info, opened) {
		file.Close()
		return nil, nil, Problem(409, "file_conflict", "The project file changed while it was opened.")
	}
	return file, opened, nil
}
