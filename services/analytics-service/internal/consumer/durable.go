// Package consumer opens JetStream durable consumers that outlive the process
// reading them.
//
// A durable belongs to the stream and is shared by every instance of a service,
// including the two that overlap during a deploy. nats.go does not treat it
// that way by default: a consumer that PullSubscribe had to create is deleted
// by that subscription's Unsubscribe or Drain. The old instance then took the
// consumer away from the new one, which went on answering queries and never
// received another command.
//
// Creating the consumer explicitly and only binding to it is what the library
// documents for keeping it.
package consumer

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/nats-io/nats.go"
)

// restoreRequestTimeout bounds the request itself, because a connection that is
// down never answers it and a context without a deadline would wait for ever.
const restoreRequestTimeout = 5 * time.Second

// Durable is one process's pull subscription to a shared durable consumer.
type Durable struct {
	Subscription *nats.Subscription

	jetStream     nats.JetStreamContext
	streamName    string
	configuration nats.ConsumerConfig
}

// Open creates the consumer, or brings an existing one to the settings given,
// and binds to it.
//
// The update is what lets a changed setting take effect. The consumer is never
// deleted any more, so without it a subject added to FilterSubjects would be
// ignored for ever, with nothing logged and that subject's messages undelivered.
func Open(jetStream nats.JetStreamContext, streamName string, configuration nats.ConsumerConfig) (*Durable, error) {
	durable := &Durable{jetStream: jetStream, streamName: streamName, configuration: configuration}
	if _, err := jetStream.UpdateConsumer(streamName, &durable.configuration); err != nil {
		return nil, fmt.Errorf("create or update consumer %s: %w", configuration.Durable, err)
	}
	// The subject is repeated because the library compares it with the
	// consumer's filter. It is empty for a consumer with several filters.
	subscription, err := jetStream.PullSubscribe(configuration.FilterSubject, "", nats.Bind(streamName, configuration.Durable), nats.ManualAck())
	if err != nil {
		return nil, fmt.Errorf("bind consumer %s: %w", configuration.Durable, err)
	}
	durable.Subscription = subscription
	return durable, nil
}

// Restore is what a consume loop calls after a fetch that failed for any reason
// other than having no messages. It waits, so a missing consumer is not
// requested in a tight loop, and then puts the consumer back if it is gone.
//
// Something can still delete it: an operator, or an instance running a version
// from before this package. The existing subscription keeps working afterwards,
// because it addresses the consumer by name.
//
// It never updates one that exists. During a deploy that would let the old
// instance put its own settings back over the new one's.
func (durable *Durable) Restore(ctx context.Context, wait time.Duration) error {
	select {
	case <-ctx.Done():
		return nil
	case <-time.After(wait):
	}
	requestContext, cancel := context.WithTimeout(ctx, restoreRequestTimeout)
	defer cancel()
	_, err := durable.jetStream.AddConsumer(durable.streamName, &durable.configuration, nats.Context(requestContext))
	// The name is in use by a consumer with other settings, so it exists.
	if err == nil || errors.Is(err, nats.ErrConsumerNameAlreadyInUse) {
		return nil
	}
	return fmt.Errorf("restore consumer %s: %w", durable.configuration.Durable, err)
}
