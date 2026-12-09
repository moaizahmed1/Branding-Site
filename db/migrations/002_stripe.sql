-- Orders created from Stripe Checkout, and the Stripe events already processed.

CREATE TABLE orders (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  plan                     text NOT NULL CHECK (plan IN ('blueprint','blueprint-plus','blueprint-elite')),
  mode                     text NOT NULL CHECK (mode IN ('payment','subscription')),
  status                   text NOT NULL CHECK (status IN ('paid','active','past_due','canceled','refunded')),
  stripe_session_id        text NOT NULL UNIQUE,
  stripe_customer_id       text,
  stripe_payment_intent_id text,
  stripe_subscription_id   text,
  amount_total             integer NOT NULL,        -- minor units (pence)
  currency                 text NOT NULL,
  customer_email           text,
  customer_name            text,
  player_name              text
);
CREATE INDEX orders_created_at_idx ON orders (created_at DESC);
CREATE INDEX orders_subscription_idx ON orders (stripe_subscription_id);
CREATE INDEX orders_payment_intent_idx ON orders (stripe_payment_intent_id);

CREATE TABLE stripe_events (
  id          text PRIMARY KEY,     -- Stripe event id
  type        text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
