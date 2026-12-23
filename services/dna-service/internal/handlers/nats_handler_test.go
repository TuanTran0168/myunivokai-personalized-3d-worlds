package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	contracts "github.com/myunivokai/myunivokai/contracts/go"
	"github.com/myunivokai/myunivokai/services/dna-service/internal/repositories"
	"github.com/nats-io/nats.go"
)

type generationServiceSpy struct {
	generateCalls int
	failureCalls  int
	failureError  error
	claimedData   []contracts.WorldClaimData
	// listedQueries is what the world-list handler passed through, which is
	// the only thing worth asserting about it here: the handler's job is to
	// decode, validate and relay, and the page itself comes from SQL this
	// package cannot run.
	listedQueries []contracts.LibraryListQueryData
	listedPage    contracts.LibraryListResponseData
	listError     error
}

func (service *generationServiceSpy) Generate(context.Context, contracts.Envelope[contracts.GenerateDNAData]) error {
	service.generateCalls++
	return nil
}

func (service *generationServiceSpy) FailGeneration(context.Context, contracts.Envelope[contracts.GenerateDNAData]) error {
	service.failureCalls++
	return service.failureError
}

func (service *generationServiceSpy) ListOwnedWorlds(_ context.Context, query contracts.LibraryListQueryData) (contracts.LibraryListResponseData, error) {
	service.listedQueries = append(service.listedQueries, query)
	return service.listedPage, service.listError
}

func TestHandleGenerationFailureDelegatesValidCommand(t *testing.T) {
	service := &generationServiceSpy{}
	handler := NewNATSHandler(service, responsePublisherStub{}, time.Second)
	envelope := contracts.NewEnvelope("job-1", contracts.GenerateDNAData{
		Family: contracts.WorldFamilyUniverse,
		Input: contracts.WorldInput{
			Nickname: "Nova", Interests: []string{"AI", "Music", "Space"}, Traits: []string{"Curious", "Calm", "Focused"},
			Goal: "Build a meaningful creative universe", Mood: "curious", FavoriteColors: []string{"#8B5CF6"}, PreferredWorldStyle: "nebula",
		},
	})
	payload, err := json.Marshal(envelope)
	if err != nil {
		t.Fatal(err)
	}
	if err := handler.HandleGenerationFailure(context.Background(), &nats.Msg{Data: payload}); err != nil {
		t.Fatal(err)
	}
	if service.failureCalls != 1 {
		t.Fatalf("failure calls = %d, want 1", service.failureCalls)
	}
}

// The terminal handler loops until this method succeeds or says the command is
// invalid. Calling a permanent refusal transient blocks every later create;
// calling an outage permanent throws away a create that would have been
// recorded once the database came back.
func TestHandleGenerationFailureSeparatesARefusedInputFromAnOutage(t *testing.T) {
	payload, err := json.Marshal(contracts.NewEnvelope("job-1", contracts.GenerateDNAData{
		Family: contracts.WorldFamilyUniverse,
		Input: contracts.WorldInput{
			Nickname: "Nova", Interests: []string{"AI", "Music", "Space"}, Traits: []string{"Curious", "Calm", "Focused"},
			Goal: "Build a meaningful creative universe", Mood: "curious", FavoriteColors: []string{"#8B5CF6"}, PreferredWorldStyle: "nebula",
		},
	}))
	if err != nil {
		t.Fatal(err)
	}
	testCases := []struct {
		name            string
		failureError    error
		expectedInvalid bool
	}{
		{name: "refused input", failureError: fmt.Errorf("ensure job: %w", repositories.ErrUnstorableInput), expectedInvalid: true},
		{name: "database outage", failureError: errors.New("connection refused")},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			handler := NewNATSHandler(&generationServiceSpy{failureError: testCase.failureError}, responsePublisherStub{}, time.Second)
			err := handler.HandleGenerationFailure(context.Background(), &nats.Msg{Data: payload})
			if !errors.Is(err, testCase.failureError) {
				t.Fatalf("error = %v, want it to wrap %v", err, testCase.failureError)
			}
			if errors.Is(err, ErrInvalidGenerateCommand) != testCase.expectedInvalid {
				t.Fatalf("error = %v, invalid = %t, want %t", err, !testCase.expectedInvalid, testCase.expectedInvalid)
			}
		})
	}
}

func (*generationServiceSpy) CompleteFamily(context.Context, string, string, contracts.Envelope[contracts.FamilyCompletedData]) error {
	return nil
}

func (*generationServiceSpy) FailFamily(context.Context, string, string, contracts.Envelope[contracts.FamilyFailedData]) error {
	return nil
}

func (service *generationServiceSpy) ClaimWorlds(_ context.Context, envelope contracts.Envelope[contracts.WorldClaimData]) error {
	service.claimedData = append(service.claimedData, envelope.Data)
	return nil
}

func (*generationServiceSpy) GetJob(context.Context, string) (contracts.Job, error) {
	return contracts.Job{}, nil
}

type responsePublisherStub struct{}

func (responsePublisherStub) Publish(string, []byte) error { return nil }

func TestHandleGenerateValidatesEnvelopeBeforeCallingService(t *testing.T) {
	service := &generationServiceSpy{}
	handler := NewNATSHandler(service, responsePublisherStub{}, time.Second)
	message := nats.NewMsg(contracts.GenerateDNACommandSubject)
	message.Data = []byte(`{"jobId":"job-1","data":{}}`)

	if err := handler.HandleGenerate(context.Background(), message); err == nil {
		t.Fatal("expected missing timestamp to be rejected")
	}
	if service.generateCalls != 0 {
		t.Fatalf("generate calls = %d, want 0", service.generateCalls)
	}
}
