-- Up Migration
-- The push settings that the owner changed (hub copy spec 5.11). One row. No
-- row is the default of the service. A time and not a yes or no: a thread
-- that ended before the owner turned the switch on sends no push.
CREATE TABLE push_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  -- When the owner turned on "Push when a thread ends". Null: it is off.
  thread_end_since timestamptz
);

-- Down Migration
DROP TABLE push_settings;
