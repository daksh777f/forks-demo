'use strict';

const { DatabaseSync } = require('node:sqlite');
const { EventEmitter } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

/**
 * Creates and returns a durable SQLite-backed store instance.
 * Uses a unique-constrained table for idempotency keys.
 */
async function createStore() {
  const filename = `idempotency-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.sqlite`;
  const dbPath = path.join(os.tmpdir(), filename);
  const db = new DatabaseSync(dbPath);

  db.exec(`
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      charge_id TEXT,
      created_at INTEGER NOT NULL
    );
  `);

  const insertStmt = db.prepare(
    `INSERT INTO idempotency_keys (key, status, created_at) VALUES (?, 'PENDING', ?)`
  );
  const updateStmt = db.prepare(
    `UPDATE idempotency_keys SET status = 'COMPLETED', charge_id = ? WHERE key = ?`
  );
  const selectStmt = db.prepare(
    `SELECT status, charge_id FROM idempotency_keys WHERE key = ?`
  );
  const deleteStmt = db.prepare(
    `DELETE FROM idempotency_keys WHERE key = ?`
  );

  const events = new EventEmitter();
  events.setMaxListeners(0);

  return {
    db,
    dbPath,
    insertStmt,
    updateStmt,
    selectStmt,
    deleteStmt,
    events
  };
}

/**
 * Handles a payment idempotently using SQLite unique key constraint semantics.
 *
 * @param {object} store - Store object created by createStore()
 * @param {string} idempotencyKey - Unique key for the transaction
 * @param {number} amount - Amount in cents
 * @param {function} chargeFn - Async function performing the actual charge
 * @returns {Promise<{ status: 'created' | 'replayed', chargeId: string }>}
 */
async function handlePayment(store, idempotencyKey, amount, chargeFn) {
  let isWinner = false;

  try {
    store.insertStmt.run(idempotencyKey, Date.now());
    isWinner = true;
  } catch (_err) {
    // Unique constraint violation means another caller won the insert race
    isWinner = false;
  }

  if (isWinner) {
    try {
      const result = await chargeFn();
      store.updateStmt.run(result.chargeId, idempotencyKey);
      store.events.emit(idempotencyKey, { status: 'COMPLETED', chargeId: result.chargeId });
      return { status: 'created', chargeId: result.chargeId };
    } catch (chargeErr) {
      store.deleteStmt.run(idempotencyKey);
      store.events.emit(idempotencyKey, { status: 'FAILED', error: chargeErr });
      throw chargeErr;
    }
  }

  // Caller lost the insert race; wait for winner to complete and read committed result
  while (true) {
    const row = store.selectStmt.get(idempotencyKey);
    if (row && row.status === 'COMPLETED') {
      return { status: 'replayed', chargeId: row.charge_id };
    }
    if (!row) {
      // Winner failed and deleted the pending row; retry handlePayment
      return handlePayment(store, idempotencyKey, amount, chargeFn);
    }

    await Promise.race([
      new Promise((resolve) => store.events.once(idempotencyKey, resolve)),
      new Promise((resolve) => setTimeout(resolve, 10))
    ]);
  }
}

module.exports = { createStore, handlePayment };

