package consumer

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/nats-io/nats-server/v2/server"
	"github.com/nats-io/nats.go"
)

const (
	testStreamName   = "COMMANDS"
	testSubject      = "commands.test"
	testDurableName  = "test-v1"
	testFetchWait    = 2 * time.Second
	testRestoreWait  = 10 * time.Millisecond
	testStartTimeout = 10 * time.Second
)

// A real server, because the defect lives in what the client library asks the
// server to do on Unsubscribe. A fake would only repeat this package's own
// belief about that.
func startJetStream(t *testing.T) string {
	t.Helper()
	natsServer, err := server.NewServer(&server.Options{
		Host: "127.0.0.1", Port: server.RANDOM_PORT, JetStream: true, StoreDir: t.TempDir(), NoLog: true, NoSigs: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	natsServer.Start()
	t.Cleanup(func() {
		natsServer.Shutdown()
		natsServer.WaitForShutdown()
	})
	if !natsServer.ReadyForConnections(testStartTimeout) {
		t.Fatal("NATS server did not start")
	}
	_, jetStream := connect(t, natsServer.ClientURL())
	if _, err := jetStream.AddStream(&nats.StreamConfig{
		Name: testStreamName, Subjects: []string{"commands.>"}, Retention: nats.WorkQueuePolicy,
	}); err != nil {
		t.Fatal(err)
	}
	return natsServer.ClientURL()
}

func connect(t *testing.T, serverURL string) (*nats.Conn, nats.JetStreamContext) {
	t.Helper()
	connection, err := nats.Connect(serverURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(connection.Close)
	jetStream, err := connection.JetStream()
	if err != nil {
		t.Fatal(err)
	}
	return connection, jetStream
}

func testConfiguration() nats.ConsumerConfig {
	return nats.ConsumerConfig{
		Durable: testDurableName, FilterSubject: testSubject, AckPolicy: nats.AckExplicitPolicy,
		AckWait: time.Minute, MaxDeliver: 5, MaxAckPending: 1000,
	}
}

func openDurable(t *testing.T, jetStream nats.JetStreamContext) *Durable {
	t.Helper()
	durable, err := Open(jetStream, testStreamName, testConfiguration())
	if err != nil {
		t.Fatal(err)
	}
	return durable
}

func assertReceivesOneMessage(t *testing.T, jetStream nats.JetStreamContext, durable *Durable, subject string) {
	t.Helper()
	if _, err := jetStream.Publish(subject, []byte("{}")); err != nil {
		t.Fatal(err)
	}
	messages, err := durable.Subscription.Fetch(1, nats.MaxWait(testFetchWait))
	if err != nil || len(messages) != 1 {
		t.Fatalf("messages = %d, error = %v", len(messages), err)
	}
	if err := messages[0].AckSync(); err != nil {
		t.Fatal(err)
	}
}

// The deploy itself: the old instance created the consumer, the new one is
// already bound to it, and the old one shuts down the way every runtime does.
func TestStoppingTheOldInstanceLeavesTheConsumerToTheNewOne(t *testing.T) {
	serverURL := startJetStream(t)
	oldConnection, oldJetStream := connect(t, serverURL)
	oldInstance := openDurable(t, oldJetStream)
	_, newJetStream := connect(t, serverURL)
	newInstance := openDurable(t, newJetStream)

	if err := oldInstance.Subscription.Unsubscribe(); err != nil {
		t.Fatal(err)
	}
	if err := oldConnection.Drain(); err != nil {
		t.Fatal(err)
	}

	assertReceivesOneMessage(t, newJetStream, newInstance, testSubject)
}

// The first deploy of this package replaces instances that still delete the
// consumer on the way out, so the new one has to survive losing it.
func TestRestoreBringsBackADeletedConsumer(t *testing.T) {
	_, jetStream := connect(t, startJetStream(t))
	durable := openDurable(t, jetStream)
	if err := jetStream.DeleteConsumer(testStreamName, testDurableName); err != nil {
		t.Fatal(err)
	}
	_, fetchError := durable.Subscription.Fetch(1, nats.MaxWait(testFetchWait))
	if fetchError == nil || errors.Is(fetchError, nats.ErrTimeout) || errors.Is(fetchError, context.DeadlineExceeded) {
		t.Fatalf("fetch error = %v; a consume loop would take it for an empty queue and never restore", fetchError)
	}

	if err := durable.Restore(context.Background(), testRestoreWait); err != nil {
		t.Fatal(err)
	}

	assertReceivesOneMessage(t, jetStream, durable, testSubject)
}

func TestRestoreStopsWaitingWhenTheServiceStops(t *testing.T) {
	_, jetStream := connect(t, startJetStream(t))
	durable := openDurable(t, jetStream)
	stoppedContext, stop := context.WithCancel(context.Background())
	stop()
	startTime := time.Now()
	if err := durable.Restore(stoppedContext, time.Hour); err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(startTime); elapsed > testFetchWait {
		t.Fatalf("restore held a stopped service for %s", elapsed)
	}
}

// Adding a world family is exactly this change, and JetStream reports nothing
// when it does not arrive.
func TestOpenAppliesChangedSettingsToAnExistingConsumer(t *testing.T) {
	const addedSubject = "commands.added"
	_, jetStream := connect(t, startJetStream(t))
	configuration := testConfiguration()
	configuration.FilterSubject = ""
	configuration.FilterSubjects = []string{testSubject, "commands.other"}
	if _, err := Open(jetStream, testStreamName, configuration); err != nil {
		t.Fatal(err)
	}
	configuration.FilterSubjects = append(configuration.FilterSubjects, addedSubject)
	configuration.MaxDeliver = -1
	configuration.AckWait = 2 * time.Minute
	durable, err := Open(jetStream, testStreamName, configuration)
	if err != nil {
		t.Fatal(err)
	}

	assertReceivesOneMessage(t, jetStream, durable, addedSubject)
	information, err := jetStream.ConsumerInfo(testStreamName, testDurableName)
	if err != nil {
		t.Fatal(err)
	}
	if information.Config.MaxDeliver != -1 || information.Config.AckWait != 2*time.Minute {
		t.Fatalf("settings were not applied: %+v", information.Config)
	}
}

func TestRestoreLeavesTheSettingsOfAnExistingConsumerAlone(t *testing.T) {
	_, jetStream := connect(t, startJetStream(t))
	oldInstance := openDurable(t, jetStream)
	newConfiguration := testConfiguration()
	newConfiguration.AckWait = 2 * time.Minute
	if _, err := Open(jetStream, testStreamName, newConfiguration); err != nil {
		t.Fatal(err)
	}

	if err := oldInstance.Restore(context.Background(), testRestoreWait); err != nil {
		t.Fatal(err)
	}

	information, err := jetStream.ConsumerInfo(testStreamName, testDurableName)
	if err != nil {
		t.Fatal(err)
	}
	if information.Config.AckWait != newConfiguration.AckWait {
		t.Fatalf("ack wait = %s, want %s", information.Config.AckWait, newConfiguration.AckWait)
	}
}

// dna-service's results consumer lists its subjects instead of naming one.
func TestOpenBindsAConsumerWithSeveralFilterSubjects(t *testing.T) {
	_, jetStream := connect(t, startJetStream(t))
	configuration := testConfiguration()
	configuration.FilterSubject = ""
	configuration.FilterSubjects = []string{testSubject, "commands.other"}
	durable, err := Open(jetStream, testStreamName, configuration)
	if err != nil {
		t.Fatal(err)
	}
	assertReceivesOneMessage(t, jetStream, durable, testSubject)
}
