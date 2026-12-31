import { DatabaseSync } from 'node:sqlite';

// Balances are money in minor units (HTG cents). Gallons are reference only, stored in milligallons (mgal).
export const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen')),
  approval_threshold_minor INTEGER NOT NULL DEFAULT 50000000,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS contracts (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  grade TEXT NOT NULL CHECK (grade IN ('diesel','premium_diesel','gasoline')),
  price_minor INTEGER NOT NULL CHECK (price_minor > 0),
  currency TEXT NOT NULL DEFAULT 'HTG',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS contracts_active ON contracts(company_id, grade) WHERE active = 1;

CREATE TABLE IF NOT EXISTS stations (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  address TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen'))
);

CREATE TABLE IF NOT EXISTS terminals (
  id INTEGER PRIMARY KEY,
  station_id INTEGER NOT NULL REFERENCES stations(id),
  label TEXT NOT NULL UNIQUE,
  activation_code TEXT,
  device_key_hash TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen','retired'))
);
CREATE UNIQUE INDEX IF NOT EXISTS one_terminal_per_station ON terminals(station_id) WHERE status != 'retired';

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  login TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN (
    'dist_admin','dist_treasury','dist_approver',
    'co_preparer','co_approver',
    'st_manager','st_attendant',
    'employee')),
  company_id INTEGER REFERENCES companies(id),
  station_id INTEGER REFERENCES stations(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled'))
);

CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY,
  user_id INTEGER UNIQUE REFERENCES users(id),
  company_id INTEGER NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  dept TEXT,
  phone TEXT NOT NULL,
  pin_hash TEXT,
  pin_failures INTEGER NOT NULL DEFAULT 0,
  pin_locked_until TEXT,
  bound_device_id TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen','inactive'))
);

-- The phone that holds an employee's wallet. The private key never leaves the phone; pin_key is
-- PBKDF2(PIN) and lets the server check the PIN proof inside offline approval codes.
CREATE TABLE IF NOT EXISTS employee_devices (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  device_id TEXT NOT NULL,
  public_key_jwk TEXT NOT NULL,
  pin_key TEXT NOT NULL,
  last_counter INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_device ON employee_devices(employee_id) WHERE status = 'active';

-- Every approval-code counter ever accepted, per device key. Offline terminals can sync out of order,
-- so replay protection is "each counter once" rather than "counters only go up".
CREATE TABLE IF NOT EXISTS used_counters (
  device_key_id INTEGER NOT NULL REFERENCES employee_devices(id),
  counter INTEGER NOT NULL,
  redemption_code TEXT NOT NULL,
  used_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (device_key_id, counter)
);

-- One row per sale an offline terminal submits, so re-sending a batch never double-posts.
CREATE TABLE IF NOT EXISTS offline_sync_log (
  client_id TEXT PRIMARY KEY,
  terminal_id INTEGER NOT NULL REFERENCES terminals(id),
  result TEXT NOT NULL,
  redemption_id INTEGER REFERENCES redemptions(id),
  exception_id INTEGER REFERENCES exceptions(id),
  detail TEXT,
  synced_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  device_id TEXT,
  terminal_id INTEGER REFERENCES terminals(id),
  expires_at TEXT NOT NULL
);

-- Failed sign-ins and activation tries, by key ("login:<login>", "ip:<address>", "activate:<address>"),
-- so guessing is slowed down even across restarts (security.ts).
CREATE TABLE IF NOT EXISTS auth_throttle (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  first_at TEXT NOT NULL,
  locked_until TEXT
);

CREATE TABLE IF NOT EXISTS funding_requests (
  id INTEGER PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL DEFAULT 'HTG',
  status TEXT NOT NULL DEFAULT 'awaiting_bank'
    CHECK (status IN ('awaiting_bank','matched','approved','rejected')),
  bank_reference TEXT,
  bank_amount_minor INTEGER,
  created_by INTEGER NOT NULL REFERENCES users(id),
  matched_by INTEGER REFERENCES users(id),
  matched_at TEXT,
  approved_by INTEGER REFERENCES users(id),
  approved_at TEXT,
  reject_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS funding_bank_ref ON funding_requests(bank_reference) WHERE bank_reference IS NOT NULL;

-- Lines imported from bank statements. Each one can fund at most one request.
CREATE TABLE IF NOT EXISTS bank_transactions (
  id INTEGER PRIMARY KEY,
  bank_reference TEXT NOT NULL UNIQUE,
  value_date TEXT,
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'HTG',
  memo TEXT,
  status TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched','matched','ignored')),
  note TEXT,
  funding_id INTEGER UNIQUE REFERENCES funding_requests(id),
  imported_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Refund of unused prepaid gallons: requested by the company, approved by the distributor,
-- then paid out by treasury (a different person from the approver).
CREATE TABLE IF NOT EXISTS refunds (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  lot_id INTEGER NOT NULL REFERENCES lots(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','paid','rejected')),
  requested_by INTEGER NOT NULL REFERENCES users(id),
  approved_by INTEGER REFERENCES users(id),
  paid_by INTEGER REFERENCES users(id),
  payout_reference TEXT UNIQUE,
  approve_entry_id INTEGER REFERENCES journal_entries(id),
  paid_entry_id INTEGER REFERENCES journal_entries(id),
  reject_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT,
  paid_at TEXT
);

CREATE TABLE IF NOT EXISTS lots (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  funding_id INTEGER NOT NULL UNIQUE REFERENCES funding_requests(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  expires_on TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen','expired')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  ref_type TEXT,
  ref_id INTEGER,
  company_id INTEGER REFERENCES companies(id),
  memo TEXT,
  reverses_entry_id INTEGER REFERENCES journal_entries(id),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS journal_lines (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
  account TEXT NOT NULL,
  unit TEXT NOT NULL,
  lot_id INTEGER NOT NULL REFERENCES lots(id),
  debit INTEGER NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit INTEGER NOT NULL DEFAULT 0 CHECK (credit >= 0),
  CHECK ((debit = 0) != (credit = 0))
);
CREATE INDEX IF NOT EXISTS journal_lines_account ON journal_lines(account, lot_id);
CREATE INDEX IF NOT EXISTS journal_lines_entry ON journal_lines(entry_id);

-- Journal is append-only: corrections are reversing entries, never edits.
CREATE TRIGGER IF NOT EXISTS journal_lines_no_update BEFORE UPDATE ON journal_lines
BEGIN SELECT RAISE(ABORT, 'journal is append-only'); END;
CREATE TRIGGER IF NOT EXISTS journal_lines_no_delete BEFORE DELETE ON journal_lines
BEGIN SELECT RAISE(ABORT, 'journal is append-only'); END;
CREATE TRIGGER IF NOT EXISTS journal_entries_no_update BEFORE UPDATE ON journal_entries
BEGIN SELECT RAISE(ABORT, 'journal is append-only'); END;
CREATE TRIGGER IF NOT EXISTS journal_entries_no_delete BEFORE DELETE ON journal_entries
BEGIN SELECT RAISE(ABORT, 'journal is append-only'); END;

-- Messages from the station or distributor to the employee who raised a dispute.
CREATE TABLE IF NOT EXISTS dispute_messages (
  id INTEGER PRIMARY KEY,
  exception_id INTEGER NOT NULL REFERENCES exceptions(id),
  author_id INTEGER REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A station's own monthly sales (all customers, not only ALFA), entered or imported by the station or the
-- distributor, including history from before ALFA (services/station-performance.ts).
CREATE TABLE IF NOT EXISTS station_actuals (
  id INTEGER PRIMARY KEY,
  station_id INTEGER NOT NULL REFERENCES stations(id),
  month TEXT NOT NULL,
  grade TEXT NOT NULL CHECK (grade IN ('diesel','gasoline')),
  gallons_mgal INTEGER NOT NULL CHECK (gallons_mgal >= 0),
  amount_minor INTEGER CHECK (amount_minor >= 0),
  source TEXT NOT NULL DEFAULT 'entry' CHECK (source IN ('entry','import')),
  entered_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (station_id, month, grade)
);

-- Suspicious fueling alerts for a person to review (services/fuel-alerts.ts). One row per pattern (dedupe_key).
CREATE TABLE IF NOT EXISTS fuel_alerts (
  id INTEGER PRIMARY KEY,
  rule TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('high','medium','low')),
  dedupe_key TEXT NOT NULL UNIQUE,
  company_id INTEGER REFERENCES companies(id),
  station_id INTEGER REFERENCES stations(id),
  employee_id INTEGER REFERENCES employees(id),
  attendant_id INTEGER REFERENCES users(id),
  terminal_id INTEGER REFERENCES terminals(id),
  redemption_ids TEXT NOT NULL DEFAULT '[]',
  facts_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','cleared','confirmed')),
  review_note TEXT,
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Sage accounting export: account codes set by finance, and which ledger entries went in which export.
CREATE TABLE IF NOT EXISTS sage_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sage_exports (
  id INTEGER PRIMARY KEY,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('summary','detail')),
  format TEXT NOT NULL CHECK (format IN ('sage100','csv')),
  entries INTEGER NOT NULL,
  lines INTEGER NOT NULL,
  debit_minor INTEGER NOT NULL,
  filename TEXT NOT NULL,
  file BLOB NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sage_exported_entries (
  entry_id INTEGER PRIMARY KEY REFERENCES journal_entries(id),
  export_id INTEGER NOT NULL REFERENCES sage_exports(id)
);

CREATE TABLE IF NOT EXISTS allocation_batches (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','pending_approval','posted','rejected')),
  recurring_id INTEGER REFERENCES recurring_allocations(id),
  prepared_by INTEGER REFERENCES users(id),
  approved_by INTEGER REFERENCES users(id),
  entry_id INTEGER REFERENCES journal_entries(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  posted_at TEXT
);

CREATE TABLE IF NOT EXISTS allocation_lines (
  id INTEGER PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES allocation_batches(id),
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','held','posted')),
  hold_reason TEXT
);

CREATE TABLE IF NOT EXISTS recurring_allocations (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  title TEXT NOT NULL,
  template_json TEXT NOT NULL,
  day_of_month INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 28),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','cancelled')),
  pause_reason TEXT,
  last_period TEXT,
  source_batch_id INTEGER REFERENCES allocation_batches(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY,
  station_id INTEGER NOT NULL REFERENCES stations(id),
  terminal_id INTEGER NOT NULL REFERENCES terminals(id),
  attendant_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','closed','held','accepted')),
  opened_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT,
  digital_json TEXT,
  pump_json TEXT,
  pos_json TEXT,
  variance_mgal INTEGER,
  variance_minor INTEGER,
  manager_note TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_shift ON shifts(terminal_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS redemptions (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  station_id INTEGER NOT NULL REFERENCES stations(id),
  terminal_id INTEGER NOT NULL REFERENCES terminals(id),
  shift_id INTEGER NOT NULL REFERENCES shifts(id),
  attendant_id INTEGER NOT NULL REFERENCES users(id),
  pump INTEGER NOT NULL,
  grade TEXT NOT NULL CHECK (grade IN ('diesel','premium_diesel','gasoline')),
  -- The attendant asks for either a quantity (gallons) or an amount (HTG); the other is derived
  -- at approval from the employee's company contract price, which is then locked.
  requested_mgal INTEGER CHECK (requested_mgal > 0),
  requested_minor INTEGER CHECK (requested_minor > 0),
  price_minor INTEGER,
  currency TEXT,
  approved_minor INTEGER,
  approved_mgal INTEGER,
  dispensed_mgal INTEGER,
  charged_minor INTEGER,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','completed','cancelled','expired')),
  employee_id INTEGER REFERENCES employees(id),
  company_id INTEGER REFERENCES companies(id),
  -- Rotating challenge shown in the terminal QR; the previous nonce stays valid for a short grace period.
  challenge_nonce TEXT NOT NULL,
  prev_nonce TEXT,
  nonce_at TEXT NOT NULL DEFAULT (datetime('now')),
  device_key_id INTEGER REFERENCES employee_devices(id),
  -- Set for sales a terminal approved while offline and synced later.
  offline INTEGER NOT NULL DEFAULT 0,
  client_id TEXT UNIQUE,
  reserve_entry_id INTEGER REFERENCES journal_entries(id),
  confirm_entry_id INTEGER REFERENCES journal_entries(id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  approved_at TEXT,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS exceptions (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('shift_variance','dispute','adjustment','offline_shortfall','offline_rejected','offline_restriction')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','proposed','resolved','rejected')),
  ref_type TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  company_id INTEGER REFERENCES companies(id),
  station_id INTEGER REFERENCES stations(id),
  summary TEXT NOT NULL,
  detail TEXT,
  proposal_json TEXT,
  proposed_by INTEGER REFERENCES users(id),
  resolved_by INTEGER REFERENCES users(id),
  resolution TEXT,
  entry_id INTEGER REFERENCES journal_entries(id),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);

-- Offline limits Bandari sets from its console: one network row ('network') and optional station rows
-- ('station:N') whose NULL columns inherit the network value. Raising risk needs a second person
-- (offline_limit_changes); lowering it applies at once.
CREATE TABLE IF NOT EXISTS offline_limits (
  scope TEXT PRIMARY KEY,
  station_id INTEGER REFERENCES stations(id),
  enabled INTEGER,
  per_sale_minor INTEGER,
  per_driver_minor INTEGER,
  per_driver_sales INTEGER,
  terminal_minor INTEGER,
  pack_hours INTEGER,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS offline_limit_changes (
  id INTEGER PRIMARY KEY,
  scope TEXT NOT NULL,
  station_id INTEGER REFERENCES stations(id),
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  raises_risk INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','applied','rejected','cancelled')),
  reason TEXT NOT NULL,
  proposed_by INTEGER NOT NULL REFERENCES users(id),
  proposed_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_by INTEGER REFERENCES users(id),
  decided_at TEXT,
  decision_note TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_limit_change ON offline_limit_changes(scope) WHERE status = 'pending';

-- Station settlement: what Bandari owes each station for fuel redeemed, settled once per fueling. Separate
-- from the ledger's "fuel sales" (stn:N:clearing), which reports read as fuel used and which settlement leaves
-- alone. Held items (open dispute or review, shift not reconciled) wait for a later settlement.
CREATE TABLE IF NOT EXISTS station_settlements (
  id INTEGER PRIMARY KEY,
  station_id INTEGER NOT NULL REFERENCES stations(id),
  period_end TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared','approved','paid','cancelled')),
  currency TEXT NOT NULL DEFAULT 'HTG',
  gross_minor INTEGER NOT NULL,
  reversals_minor INTEGER NOT NULL DEFAULT 0,
  net_minor INTEGER NOT NULL,
  sales_count INTEGER NOT NULL,
  held_count INTEGER NOT NULL DEFAULT 0,
  held_minor INTEGER NOT NULL DEFAULT 0,
  override_note TEXT,
  prepared_by INTEGER NOT NULL REFERENCES users(id),
  prepared_at TEXT NOT NULL DEFAULT (datetime('now')),
  approved_by INTEGER REFERENCES users(id),
  approved_at TEXT,
  paid_by INTEGER REFERENCES users(id),
  paid_at TEXT,
  payment_reference TEXT,
  cancelled_by INTEGER REFERENCES users(id),
  cancelled_at TEXT,
  cancel_reason TEXT
);

CREATE TABLE IF NOT EXISTS settlement_items (
  id INTEGER PRIMARY KEY,
  settlement_id INTEGER NOT NULL REFERENCES station_settlements(id),
  kind TEXT NOT NULL CHECK (kind IN ('sale','reversal')),
  redemption_id INTEGER NOT NULL REFERENCES redemptions(id),
  -- A reversal item is a refund posted after its sale was already settled (deducted from this settlement).
  entry_id INTEGER REFERENCES journal_entries(id),
  amount_minor INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('included','held')),
  hold_reason TEXT,
  -- Included on purpose despite a hold (needs the approver's sign-off with the settlement).
  override INTEGER NOT NULL DEFAULT 0,
  -- 0 once the settlement is cancelled, so its items can be settled again.
  active INTEGER NOT NULL DEFAULT 1
);
-- Each fueling, and each later refund, is settled at most once.
CREATE UNIQUE INDEX IF NOT EXISTS settlement_sale_once ON settlement_items(redemption_id) WHERE kind = 'sale' AND status = 'included' AND active = 1;
CREATE UNIQUE INDEX IF NOT EXISTS settlement_reversal_once ON settlement_items(entry_id) WHERE kind = 'reversal' AND status = 'included' AND active = 1;
CREATE INDEX IF NOT EXISTS settlement_items_by_settlement ON settlement_items(settlement_id);

-- Pilot review: short ratings from drivers (after a fueling), attendants (after a shift) and anyone (general),
-- read by the distributor. One rating per fueling or shift per person.
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,
  context TEXT NOT NULL CHECK (context IN ('fueling','shift','general')),
  redemption_id INTEGER REFERENCES redemptions(id),
  shift_id INTEGER REFERENCES shifts(id),
  company_id INTEGER REFERENCES companies(id),
  station_id INTEGER REFERENCES stations(id),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','read')),
  read_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS feedback_fueling_once ON feedback(user_id, redemption_id) WHERE redemption_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS feedback_shift_once ON feedback(user_id, shift_id) WHERE shift_id IS NOT NULL;

-- The pilot being reviewed (one row): its dates, the client company, and the voucher programme's figures
-- before ALFA, entered by the distributor for the before/after comparison.
CREATE TABLE IF NOT EXISTS pilot_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT,
  start_date TEXT,
  end_date TEXT,
  company_id INTEGER REFERENCES companies(id),
  baseline_json TEXT,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  actor_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  data_json TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

type Param = string | number | bigint | null | Uint8Array;

export class Db {
  readonly raw: DatabaseSync;
  private depth = 0;

  constructor(path = ':memory:') {
    this.raw = new DatabaseSync(path);
    // WAL lets reads continue during a write. synchronous = FULL syncs every commit to disk, so a power cut
    // cannot lose a fueling or a deposit that was already confirmed. busy_timeout waits for a backup or the
    // replication process instead of failing straight away.
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');
    this.raw.exec(SCHEMA);
    // Columns added after the first release: existing databases get them on open (CREATE TABLE IF NOT EXISTS
    // leaves an existing table as it was). Station location and opening hours feed the station map.
    this.addColumns('stations', { lat: 'REAL', lng: 'REAL', hours: 'TEXT' });
    this.addColumns('stations', { service_status: "TEXT NOT NULL DEFAULT 'open'", service_note: 'TEXT', service_since: 'TEXT' });
    // Monthly target for ALFA sales at the station, in thousandths of a gallon (set by Bandari; null = none).
    this.addColumns('stations', { target_mgal: 'INTEGER' });
    // Idle sign-out for back-office sessions, and activation codes that expire.
    this.addColumns('sessions', { last_seen: 'TEXT' });
    this.addColumns('terminals', { activation_expires_at: 'TEXT' });
    // Two-step sign-in (two-step.ts).
    this.addColumns('users', { must_change_password: 'INTEGER NOT NULL DEFAULT 0' });
    // Driver restrictions, set by the company: fuel types, stations, spending caps and vehicle plate. NULL means
    // no restriction. The plate is copied onto each fueling so the record shows the vehicle at the time.
    this.addColumns('employees', {
      allowed_grades: 'TEXT', station_ids: 'TEXT', per_fill_cap_minor: 'INTEGER', daily_cap_minor: 'INTEGER',
      monthly_cap_minor: 'INTEGER', vehicle_plate: 'TEXT',
      // Gallon caps (thousandths of a gallon), alongside the HTG caps: whichever is reached first applies.
      per_fill_cap_mgal: 'INTEGER', daily_cap_mgal: 'INTEGER', monthly_cap_mgal: 'INTEGER',
      // The driver's vehicle, shown to the attendant with the plate: type (pickup, car, truck...), make and model,
      // color and a short description.
      vehicle_type: 'TEXT', vehicle_model: 'TEXT', vehicle_color: 'TEXT', vehicle_description: 'TEXT',
    });
    this.addColumns('companies', { require_plate: 'INTEGER NOT NULL DEFAULT 0' });
    // Allocation for one fuel (earmarks.ts): the line's fuel and, when given in gallons, the gallons; each fueling
    // records how much of its fuel's set-aside it used.
    this.addColumns('allocation_lines', { grade: 'TEXT', mgal: 'INTEGER' });
    this.addColumns('redemptions', { earmark_minor: 'INTEGER NOT NULL DEFAULT 0', vehicle_desc: 'TEXT' });
    // SMS to drivers (services/sms-outbox.ts): one row per message, sent by a background worker.
    this.raw.exec(`
      CREATE TABLE IF NOT EXISTS sms_outbox (
        id INTEGER PRIMARY KEY,
        notification_id INTEGER REFERENCES notifications(id),
        employee_id INTEGER REFERENCES employees(id),
        phone TEXT NOT NULL,
        body TEXT NOT NULL,
        segments INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','logged','cancelled')),
        provider TEXT,
        provider_id TEXT,
        error TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        sent_at TEXT
      );
      CREATE INDEX IF NOT EXISTS sms_outbox_queued ON sms_outbox (status, id);
      CREATE INDEX IF NOT EXISTS sms_outbox_notification ON sms_outbox (notification_id);`);
    this.addColumns('employees', { sms_opt_out: 'INTEGER NOT NULL DEFAULT 0' });
    // Terminal alerts: a terminal silent during an open shift (services/terminal-alerts.ts).
    this.raw.exec(`
      CREATE TABLE IF NOT EXISTS terminal_alerts (
        id INTEGER PRIMARY KEY,
        terminal_id INTEGER NOT NULL REFERENCES terminals(id),
        station_id INTEGER NOT NULL REFERENCES stations(id),
        shift_id INTEGER REFERENCES shifts(id),
        last_contact_at TEXT NOT NULL,
        opened_at TEXT NOT NULL,
        resolved_at TEXT,
        resolution TEXT CHECK (resolution IN ('back_online','shift_closed'))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS terminal_alerts_open ON terminal_alerts (terminal_id) WHERE resolved_at IS NULL;`);
    // In-app notifications (services/notifications.ts), and a station's service status (closed / open).
    this.raw.exec(`
      CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY,
        sender TEXT NOT NULL CHECK (sender IN ('distributor','company')),
        company_id INTEGER REFERENCES companies(id),
        kind TEXT NOT NULL CHECK (kind IN ('announcement','promotion','station_closed','station_open','company')),
        title TEXT NOT NULL,
        body TEXT,
        station_id INTEGER REFERENCES stations(id),
        to_drivers INTEGER NOT NULL DEFAULT 0,
        to_company_staff INTEGER NOT NULL DEFAULT 0,
        to_stations INTEGER NOT NULL DEFAULT 0,
        company_ids TEXT,
        station_ids TEXT,
        employee_ids TEXT,
        starts_at TEXT NOT NULL DEFAULT (datetime('now')),
        ends_at TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','withdrawn')),
        created_by INTEGER REFERENCES users(id),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        withdrawn_at TEXT
      );
      CREATE TABLE IF NOT EXISTS notification_reads (
        notification_id INTEGER NOT NULL REFERENCES notifications(id),
        user_id INTEGER NOT NULL REFERENCES users(id),
        read_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (notification_id, user_id)
      );`);
    // Station corrections when a vehicle could not take all the fuel, approved by the station manager.
    this.raw.exec(`
      CREATE TABLE IF NOT EXISTS fuel_corrections (
        id INTEGER PRIMARY KEY,
        redemption_id INTEGER NOT NULL REFERENCES redemptions(id),
        station_id INTEGER NOT NULL REFERENCES stations(id),
        shift_id INTEGER REFERENCES shifts(id),
        mgal_before INTEGER NOT NULL,
        mgal_after INTEGER NOT NULL CHECK (mgal_after >= 0),
        refund_minor INTEGER NOT NULL CHECK (refund_minor > 0),
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','rejected','cancelled')),
        requested_by INTEGER REFERENCES users(id),
        decided_by INTEGER REFERENCES users(id),
        decided_at TEXT,
        decision_note TEXT,
        entry_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS fuel_corrections_open ON fuel_corrections (redemption_id) WHERE status IN ('pending','applied');`);
    // Fuel price changes for many companies at once (services/price-changes.ts).
    this.raw.exec(`
      CREATE TABLE IF NOT EXISTS price_changes (
        id INTEGER PRIMARY KEY,
        grade TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('set','shift')),
        value_minor INTEGER NOT NULL,
        company_ids TEXT,
        effective_at TEXT,
        note TEXT NOT NULL,
        preview_json TEXT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','scheduled','applied','rejected','cancelled')),
        created_by INTEGER REFERENCES users(id),
        approved_by INTEGER REFERENCES users(id),
        decided_at TEXT,
        decision_note TEXT,
        applied_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );`);
    this.raw.exec(`
      CREATE TABLE IF NOT EXISTS fuel_earmarks (
        employee_id INTEGER NOT NULL REFERENCES employees(id),
        grade TEXT NOT NULL,
        remaining_minor INTEGER NOT NULL CHECK (remaining_minor >= 0),
        PRIMARY KEY (employee_id, grade)
      );`);
    this.addColumns('redemptions', { vehicle_plate: 'TEXT' });
    // Terminal health for the console: last contact, the offline queue it reported, its offline pack.
    this.addColumns('terminals', {
      heartbeat_at: 'TEXT', queued_count: 'INTEGER NOT NULL DEFAULT 0', queued_oldest_at: 'TEXT', queued_minor: 'INTEGER NOT NULL DEFAULT 0',
      pack_at: 'TEXT', pack_valid_until: 'TEXT', last_sync_at: 'TEXT', pack_limits_json: 'TEXT',
    });
    this.allowExceptionKind('offline_restriction');
    // Premium diesel, sold at its own contract price (databases from before it keep the two-grade CHECK until rebuilt).
    this.widenCheck('contracts', "grade IN ('diesel','gasoline')", "grade IN ('diesel','premium_diesel','gasoline')");
    this.widenCheck('redemptions', "grade IN ('diesel','gasoline')", "grade IN ('diesel','premium_diesel','gasoline')");
    this.addColumns('users', { totp_secret: 'TEXT', totp_pending: 'TEXT', totp_enabled_at: 'TEXT', totp_last_step: 'INTEGER' });
    this.raw.exec(`
      CREATE TABLE IF NOT EXISTS recovery_codes (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id),
        code_hash TEXT NOT NULL,
        used_at TEXT
      );
      CREATE INDEX IF NOT EXISTS recovery_codes_user ON recovery_codes (user_id);
      CREATE TABLE IF NOT EXISTS two_step_tickets (
        ticket_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id),
        device_id TEXT,
        tries INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL
      );`);
  }

  /**
   * Databases created before a new exception kind existed have the old CHECK list. SQLite cannot change a
   * CHECK in place, so the table is rebuilt once with the same rows (ids kept, so references still hold).
   */
  private allowExceptionKind(kind: string) {
    const row = this.raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'exceptions'").get() as { sql: string };
    if (row.sql.includes(`'${kind}'`)) return;
    const created = row.sql.replace(/'offline_rejected'\)/, `'offline_rejected','${kind}')`);
    if (!created.includes(`'${kind}'`)) throw new Error('Cannot add exception kind: unexpected table definition');
    this.rebuild('exceptions', created);
  }

  /** Replaces one CHECK expression in a table created before it was widened. */
  private widenCheck(table: string, from: string, to: string) {
    const row = this.raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string };
    if (!row.sql.includes(from)) return;
    this.rebuild(table, row.sql.replace(from, to));
  }

  /** Rebuilds a table from a new definition with the same columns and rows (ids kept, so references hold). */
  private rebuild(table: string, definition: string) {
    const created = definition.replace(new RegExp(`^CREATE TABLE (IF NOT EXISTS )?"?${table}"?`), `CREATE TABLE ${table}_rebuilt`);
    if (!created.startsWith(`CREATE TABLE ${table}_rebuilt`)) throw new Error(`Cannot rebuild ${table}: unexpected table definition`);
    const indexes = (this.raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(table) as { sql: string }[]).map((r) => r.sql);
    this.raw.exec('PRAGMA foreign_keys = OFF');
    try {
      this.raw.exec('BEGIN');
      this.raw.exec(created);
      this.raw.exec(`INSERT INTO ${table}_rebuilt SELECT * FROM ${table}`);
      this.raw.exec(`DROP TABLE ${table}`);
      this.raw.exec(`ALTER TABLE ${table}_rebuilt RENAME TO ${table}`);
      for (const sql of indexes) this.raw.exec(sql);
      this.raw.exec('COMMIT');
    } catch (err) {
      this.raw.exec('ROLLBACK');
      throw err;
    } finally {
      this.raw.exec('PRAGMA foreign_keys = ON');
    }
  }

  private addColumns(table: string, columns: Record<string, string>) {
    const have = new Set((this.raw.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
    for (const [name, type] of Object.entries(columns)) if (!have.has(name)) this.raw.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }

  /** Writes the WAL back into the main file and closes the database (on shutdown). */
  close() {
    try { this.raw.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* in-memory or already closed */ }
    this.raw.close();
  }

  all<T = any>(sql: string, ...params: Param[]): T[] {
    return this.raw.prepare(sql).all(...params) as T[];
  }

  get<T = any>(sql: string, ...params: Param[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as T | undefined;
  }

  run(sql: string, ...params: Param[]): { id: number; changes: number } {
    const r = this.raw.prepare(sql).run(...params);
    return { id: Number(r.lastInsertRowid), changes: Number(r.changes) };
  }

  /** Runs fn atomically. Nested calls join the outer transaction. */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.raw.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const out = fn();
      this.raw.exec('COMMIT');
      return out;
    } catch (err) {
      this.raw.exec('ROLLBACK');
      throw err;
    } finally {
      this.depth--;
    }
  }

  audit(actorId: number | null, action: string, entity: string, entityId: number | null, data?: unknown) {
    this.run(
      'INSERT INTO audit_log (actor_id, action, entity, entity_id, data_json) VALUES (?,?,?,?,?)',
      actorId, action, entity, entityId, data === undefined ? null : JSON.stringify(data),
    );
  }
}
