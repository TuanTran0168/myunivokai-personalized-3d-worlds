package repositories

import (
	"errors"
	"fmt"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

// The distinction decides whether a command is retried for ever or discarded,
// so both directions matter: a refused value must not look like an outage, and
// an outage must not look like a refused value.
func TestOnlyADataExceptionIsPermanent(t *testing.T) {
	testCases := []struct {
		name     string
		err      error
		expected bool
	}{
		{name: "untranslatable character", err: &pgconn.PgError{Code: "22P05"}, expected: true},
		{name: "wrapped invalid text", err: fmt.Errorf("insert: %w", &pgconn.PgError{Code: "22P02"}), expected: true},
		{name: "unique violation", err: &pgconn.PgError{Code: postgresUniqueViolationCode}},
		{name: "too many connections", err: &pgconn.PgError{Code: "53300"}},
		{name: "database shutting down", err: &pgconn.PgError{Code: "57P01"}},
		{name: "network failure", err: errors.New("connection refused")},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			mappedError := mapUnstorableInput(testCase.err)
			if actual := errors.Is(mappedError, ErrUnstorableInput); actual != testCase.expected {
				t.Fatalf("unstorable = %t, want %t", actual, testCase.expected)
			}
			if !errors.Is(mappedError, testCase.err) {
				t.Fatalf("mapped error %v lost its cause", mappedError)
			}
		})
	}
}
