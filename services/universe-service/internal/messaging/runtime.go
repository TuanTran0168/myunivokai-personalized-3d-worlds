package messaging

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	contracts "github.com/myunivokai/myunivokai/contracts/go"
	"github.com/myunivokai/myunivokai/services/universe-service/internal/handlers"
	"github.com/myunivokai/myunivokai/services/universe-service/internal/repositories"
	"github.com/myunivokai/myunivokai/services/universe-service/internal/services"
	"github.com/myunivokai/myunivokai/shared/family-platform/go/config"
	"github.com/myunivokai/myunivokai/shared/family-platform/go/consumer"
	"github.com/nats-io/nats.go"
	"github.com/rs/zerolog/log"
)

const (
	composeDurableName        = "universe-compose-v1"
	worldClaimDurableName     = "universe-world-claim-v1"
	queryQueueName            = "universe-service-v1"
	consumerMaximumAckPending = 1000
)

type queryBinding struct {
	subject string
	handler nats.MsgHandler
}

type Runtime struct {
	config        config.Config
	connection    *nats.Conn
	jetStream     nats.JetStreamContext
	store         repositories.Store
	natsHandler   *handlers.NATSHandler
	subscriptions []*nats.Subscription
	waitGroup     sync.WaitGroup
}

func NewRuntime(serviceConfig config.Config, store repositories.Store, worldService *services.WorldService) (*Runtime, error) {
	connectionOptions := []nats.Option{
		nats.Name("myunivokai-universe"),
		nats.Timeout(serviceConfig.NATSConnectTimeout),
		nats.MaxReconnects(-1),
		nats.ReconnectWait(serviceConfig.NATSReconnectWait),
	}
	if serviceConfig.NATSCredentialsFile != "" {
		connectionOptions = append(connectionOptions, nats.UserCredentials(serviceConfig.NATSCredentialsFile))
	} else if serviceConfig.NATSUsername != "" {
		connectionOptions = append(connectionOptions, nats.UserInfo(serviceConfig.NATSUsername, serviceConfig.NATSPassword))
	}
	connection, err := nats.Connect(serviceConfig.NATSURL, connectionOptions...)
	if err != nil {
		return nil, err
	}
	jetStream, err := connection.JetStream()
	if err != nil {
		connection.Close()
		return nil, err
	}
	return &Runtime{
		config: serviceConfig, connection: connection, jetStream: jetStream, store: store,
		natsHandler: handlers.NewNATSHandler(worldService, connection, jetStream, serviceConfig.QueryTimeout),
	}, nil
}

func (runtime *Runtime) Run(ctx context.Context) error {
	composeConsumer, err := consumer.Open(runtime.jetStream, contracts.CommandsStream, nats.ConsumerConfig{
		Durable:       composeDurableName,
		FilterSubject: contracts.ComposeUniverseCommandSubject,
		AckPolicy:     nats.AckExplicitPolicy,
		AckWait:       runtime.config.ConsumerAckWait,
		MaxDeliver:    runtime.config.ConsumerMaximumDeliveries,
		MaxAckPending: consumerMaximumAckPending,
	})
	if err != nil {
		return fmt.Errorf("subscribe universe commands: %w", err)
	}
	runtime.subscriptions = append(runtime.subscriptions, composeConsumer.Subscription)
	// Its own durable, not a second filter on the compose consumer:
	// MYUNIVOKAI_COMMANDS is a WorkQueue stream, so one subject is served by
	// exactly one consumer, and a claim queued behind a composition would wait
	// on work it has nothing to do with.
	claimConsumer, err := consumer.Open(runtime.jetStream, contracts.CommandsStream, nats.ConsumerConfig{
		Durable:       worldClaimDurableName,
		FilterSubject: contracts.ClaimUniverseWorldsCommandSubject,
		AckPolicy:     nats.AckExplicitPolicy,
		AckWait:       runtime.config.ConsumerAckWait,
		// Unbounded, unlike the compose consumer. A composition that keeps
		// failing has a job to mark failed and a visitor to tell; a claim has
		// neither, so giving up would silently cost somebody their worlds.
		MaxDeliver:    -1,
		MaxAckPending: consumerMaximumAckPending,
	})
	if err != nil {
		runtime.unsubscribeAll()
		return fmt.Errorf("subscribe universe world claims: %w", err)
	}
	runtime.subscriptions = append(runtime.subscriptions, claimConsumer.Subscription)
	queryBindings := []queryBinding{
		{subject: contracts.UniverseWorldListQuerySubject, handler: runtime.natsHandler.HandleWorldListQuery},
		{subject: contracts.UniverseWorldGetQuerySubject, handler: runtime.natsHandler.HandleWorldGetQuery},
		{subject: contracts.UniverseVariantCreateSubject, handler: runtime.natsHandler.HandleVariantCreateQuery},
		{subject: contracts.UniverseVariantSelectSubject, handler: runtime.natsHandler.HandleVariantSelectQuery},
		{subject: contracts.UniverseWorldPublishSubject, handler: runtime.natsHandler.HandleWorldPublishQuery},
		{subject: contracts.UniverseWorldUnpublishSubject, handler: runtime.natsHandler.HandleWorldUnpublishQuery},
		{subject: contracts.UniverseWorldDeleteSubject, handler: runtime.natsHandler.HandleWorldDeleteQuery},
		{subject: contracts.UniverseShareGetQuerySubject, handler: runtime.natsHandler.HandleShareGetQuery},
	}
	for _, binding := range queryBindings {
		subscription, subscribeError := runtime.connection.QueueSubscribe(binding.subject, queryQueueName, runtime.loggedQuery(binding.handler))
		if subscribeError != nil {
			runtime.unsubscribeAll()
			return fmt.Errorf("subscribe universe query %s: %w", binding.subject, subscribeError)
		}
		runtime.subscriptions = append(runtime.subscriptions, subscription)
	}
	if err := runtime.connection.FlushTimeout(runtime.config.NATSConnectTimeout); err != nil {
		runtime.unsubscribeAll()
		return fmt.Errorf("flush universe subscriptions: %w", err)
	}
	runtime.waitGroup.Add(3)
	go runtime.consumeCompositions(ctx, composeConsumer)
	go runtime.consumeWorldClaims(ctx, claimConsumer)
	go runtime.publishOutbox(ctx)
	return nil
}

func (runtime *Runtime) Close() {
	runtime.unsubscribeAll()
	runtime.waitGroup.Wait()
	_ = runtime.connection.Drain()
	runtime.connection.Close()
}

func (runtime *Runtime) unsubscribeAll() {
	for _, subscription := range runtime.subscriptions {
		_ = subscription.Unsubscribe()
	}
	runtime.subscriptions = nil
}

func (runtime *Runtime) consumeCompositions(ctx context.Context, durableConsumer *consumer.Durable) {
	defer runtime.waitGroup.Done()
	for {
		select {
		case <-ctx.Done():
			return
		default:
		}
		messages, err := durableConsumer.Subscription.Fetch(runtime.config.ConsumerFetchBatchSize, nats.MaxWait(runtime.config.ConsumerFetchMaximumWait))
		if err != nil {
			if errors.Is(err, nats.ErrTimeout) || errors.Is(err, context.DeadlineExceeded) {
				continue
			}
			log.Error().Err(err).Msg("fetch universe composition")
			if restoreError := durableConsumer.Restore(ctx, runtime.config.ConsumerRetryDelay); restoreError != nil {
				log.Error().Err(restoreError).Msg("restore NATS consumer")
			}
			continue
		}
		for _, message := range messages {
			messageStartTime := time.Now()
			if err := runtime.natsHandler.HandleComposition(ctx, message); err != nil {
				metadata, metadataError := message.Metadata()
				if metadataError == nil && int(metadata.NumDelivered) >= runtime.config.ConsumerMaximumDeliveries {
					runtime.publishTerminalCompositionFailure(ctx, message)
					continue
				}
				// Subject only, never the payload: a job/world/profile id inside it
				// is not secret, but this line is meant to answer "is anything
				// moving" at a glance, not to become a second place a body's shape
				// has to be kept privacy-safe.
				log.Warn().Str("subject", message.Subject).Dur("duration", time.Since(messageStartTime)).Err(err).Msg("universe message processing failed, will retry")
				_ = message.NakWithDelay(runtime.config.ConsumerRetryDelay)
				continue
			}
			log.Info().Str("subject", message.Subject).Dur("duration", time.Since(messageStartTime)).Msg("universe message processed")
			_ = message.Ack()
		}
	}
}

// consumeWorldClaims is consumeCompositions without the terminal-failure
// branch, written as a sibling rather than as one loop taking a handler.
//
// The two differ in the part that matters: a composition that has failed too
// many times must publish a failure event so the visitor's job stops saying
// "processing", while a claim must never stop retrying. Folding them together
// would mean a nil terminal handler standing in for that whole argument.
func (runtime *Runtime) consumeWorldClaims(ctx context.Context, durableConsumer *consumer.Durable) {
	defer runtime.waitGroup.Done()
	for {
		select {
		case <-ctx.Done():
			return
		default:
		}
		messages, err := durableConsumer.Subscription.Fetch(runtime.config.ConsumerFetchBatchSize, nats.MaxWait(runtime.config.ConsumerFetchMaximumWait))
		if err != nil {
			if errors.Is(err, nats.ErrTimeout) || errors.Is(err, context.DeadlineExceeded) {
				continue
			}
			log.Error().Err(err).Msg("fetch universe world claim")
			if restoreError := durableConsumer.Restore(ctx, runtime.config.ConsumerRetryDelay); restoreError != nil {
				log.Error().Err(restoreError).Msg("restore NATS consumer")
			}
			continue
		}
		for _, message := range messages {
			messageStartTime := time.Now()
			if err := runtime.natsHandler.HandleWorldClaim(ctx, message); err != nil {
				// Unreadable rather than merely failed, so it is discarded.
				// This loop naks for ever by design, which is right for a
				// database that is down and wrong for a message no future
				// attempt could apply.
				if errors.Is(err, handlers.ErrInvalidWorldClaimCommand) {
					log.Error().Err(err).Str("subject", message.Subject).Msg("discard invalid world claim command")
					_ = message.Term()
					continue
				}
				// Subject only, never the payload: this payload is an account
				// id and an anonymous id, which together are the one pair that
				// ties a person to their worlds.
				log.Warn().Str("subject", message.Subject).Dur("duration", time.Since(messageStartTime)).Err(err).Msg("universe world claim failed, will retry")
				_ = message.NakWithDelay(runtime.config.ConsumerRetryDelay)
				continue
			}
			log.Info().Str("subject", message.Subject).Dur("duration", time.Since(messageStartTime)).Msg("universe world claim processed")
			_ = message.Ack()
		}
	}
}

func (runtime *Runtime) publishTerminalCompositionFailure(ctx context.Context, message *nats.Msg) {
	for {
		publishContext, cancel := context.WithTimeout(ctx, runtime.config.NATSPublishTimeout)
		err := runtime.natsHandler.PublishCompositionFailure(publishContext, message)
		cancel()
		if err == nil {
			_ = message.Term()
			return
		} else if errors.Is(err, handlers.ErrInvalidCompositionCommand) {
			log.Error().Err(err).Msg("discard invalid universe composition command")
			_ = message.Term()
			return
		} else {
			log.Error().Err(err).Msg("publish terminal universe failure")
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(runtime.config.ConsumerRetryDelay):
		}
	}
}

func (runtime *Runtime) publishOutbox(ctx context.Context) {
	defer runtime.waitGroup.Done()
	ticker := time.NewTicker(runtime.config.OutboxPollInterval)
	defer ticker.Stop()
	for {
		if err := runtime.publishOutboxBatch(ctx); err != nil && !errors.Is(err, context.Canceled) {
			log.Error().Err(err).Msg("publish universe outbox batch")
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (runtime *Runtime) publishOutboxBatch(ctx context.Context) error {
	messages, err := runtime.store.PendingOutbox(ctx, runtime.config.OutboxBatchSize)
	if err != nil {
		return err
	}
	for _, outboxMessage := range messages {
		message := nats.NewMsg(outboxMessage.Subject)
		message.Header.Set(nats.MsgIdHdr, outboxMessage.MessageID)
		message.Data = outboxMessage.Payload
		publishContext, cancel := context.WithTimeout(ctx, runtime.config.NATSPublishTimeout)
		_, publishError := runtime.jetStream.PublishMsg(message, nats.Context(publishContext))
		cancel()
		if publishError != nil {
			return publishError
		}
		if err := runtime.store.MarkOutboxPublished(ctx, outboxMessage.ID); err != nil {
			return err
		}
	}
	return nil
}

// loggedQuery wraps a Core NATS query responder with one structured line per
// request answered — the request-level signal this repo's HTTP services get
// for free from middleware.Logging, which a bare NATS subscriber has no
// equivalent of. Subject only, same reasoning as consumeCompositions()'s own
// logging: it identifies which query ran without touching a payload that
// might carry a profile or world's contents.
func (runtime *Runtime) loggedQuery(handler nats.MsgHandler) nats.MsgHandler {
	return func(message *nats.Msg) {
		queryStartTime := time.Now()
		handler(message)
		log.Info().Str("subject", message.Subject).Dur("duration", time.Since(queryStartTime)).Msg("universe query answered")
	}
}

// PublishServiceStarted announces this boot so the read model can show it.
//
// A process cannot report its own death - an OOM kill or SIGKILL runs no
// handler - so it reports the start, and a start nobody scheduled is the
// evidence that a stop happened. That inference holds on any host, which is
// why this is a durable event and not part of the gateway's wake mechanism:
// waking belongs to one hosting tier, restarting belongs to running software.
//
// Published to JetStream rather than Core NATS because analytics-service is
// usually asleep. A Core publish with no subscriber is simply lost, which
// would leave the record empty for exactly the services that restart most.
// The Msg-Id is the instance id, so a JetStream redelivery cannot become a
// second boot.
//
// The caller must not treat a failure here as fatal. Announcing a start is
// not why this process exists, and refusing to run because a telemetry
// publish failed would turn an observability gap into an outage.
func (runtime *Runtime) PublishServiceStarted(ctx context.Context, bootDuration time.Duration) error {
	data := contracts.NewServiceStartedData(contracts.ServiceNameUniverse, bootDuration)
	subject, err := contracts.ServiceStartedEventSubject(data.Service)
	if err != nil {
		return err
	}
	payload, err := json.Marshal(contracts.NewEnvelope(data.InstanceID, data))
	if err != nil {
		return err
	}
	message := nats.NewMsg(subject)
	message.Header.Set(nats.MsgIdHdr, data.InstanceID)
	message.Data = payload
	publishContext, cancel := context.WithTimeout(ctx, runtime.config.NATSPublishTimeout)
	defer cancel()
	if _, err := runtime.jetStream.PublishMsg(message, nats.Context(publishContext)); err != nil {
		return err
	}
	log.Info().Str("instance_id", data.InstanceID).Str("version", data.Version).Int64("boot_ms", data.BootDurationMS).Msg("service start announced")
	return nil
}
