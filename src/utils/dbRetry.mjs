/**
 * Which database failures are worth trying again, and for how long.
 *
 * Two kinds are retried:
 *
 *  - A connection could not be obtained at all, so nothing ran. This is what a
 *    paused Azure SQL serverless database looks like while it wakes up: the
 *    first connection attempts hang or are refused for about a minute, then
 *    succeed. These are retried until CONNECT_BUDGET_MS has passed.
 *  - A transient fault on a connection that did work (deadlock victim,
 *    throttling, a dropped socket). These get QUERY_ATTEMPTS quick tries.
 *
 * Everything else (bad object names, constraint violations, validation) is
 * final and fails at once.
 */

// SQL Server / Azure SQL error numbers worth retrying: deadlock victim, database
// unavailable or reconfiguring, throttling, and transport failures.
const TRANSIENT_SQL_ERRORS = new Set([
  64, 233, 1205, 4060, 4221, 10053, 10054, 10060, 10928, 10929,
  40143, 40197, 40501, 40540, 40613, 42108, 42109, 49918, 49919, 49920,
]);
const TRANSIENT_CODES = new Set(['ESOCKET', 'ECONNCLOSED', 'ECONNRESET', 'ENOTOPEN', 'ETIMEOUT']);

/** Tries for a transient fault on a working connection. */
export const QUERY_ATTEMPTS = 3;
/** No new connection attempt starts after this long. Azure documents a resume as "generally about one minute". */
export const CONNECT_BUDGET_MS = 150000;
/** Microsoft's guidance for Azure SQL: wait 5 seconds before the first retry, then back off. */
const CONNECT_FIRST_DELAY_MS = 5000;
const CONNECT_MAX_DELAY_MS = 20000;
const QUERY_FIRST_DELAY_MS = 1000;

/**
 * The connection pool gave up waiting for a connection. The pool library's
 * TimeoutError sets neither a name nor a code, so it is recognised by its class.
 */
function isPoolTimeout(error) {
  return error?.constructor?.name === 'TimeoutError' || /^operation timed out for an unknown reason/.test(error?.message || '');
}

/**
 * True when no connection could be obtained, so the operation never started:
 * the pool timed out waiting, the driver's connect timed out or its socket
 * failed, or Azure answered that the database is not available yet (error 40613).
 */
export function isConnectFailure(error) {
  if (!error || error.status) return false;
  if (isPoolTimeout(error)) return true;
  if (error.name !== 'ConnectionError') return false;
  if (error.code === 'ETIMEOUT' || error.code === 'ESOCKET') return true;
  // A refused login carries only the server's message; 40613 reads
  // "Database '…' on server '…' is not currently available. Please retry the connection later."
  return error.code === 'ELOGIN' && /is not currently available/i.test(error.message || '');
}

export function isTransientDbError(error) {
  if (!error || error.status) return false;
  if (isConnectFailure(error)) return true;
  if (error.name === 'ConnectionError') return true;
  if (TRANSIENT_CODES.has(error.code)) return true;
  const number = error.number ?? error.originalError?.info?.number;
  return TRANSIENT_SQL_ERRORS.has(number);
}

/**
 * How long to wait before trying again, or null when the failure is final.
 * attempt is the number of the try that just failed (1 for the first);
 * elapsedMs is the time since the first try started.
 */
export function retryDelayMs(error, attempt, elapsedMs) {
  if (!isTransientDbError(error)) return null;
  if (isConnectFailure(error)) {
    if (elapsedMs >= CONNECT_BUDGET_MS) return null;
    return Math.min(CONNECT_FIRST_DELAY_MS * 2 ** (attempt - 1), CONNECT_MAX_DELAY_MS);
  }
  if (attempt >= QUERY_ATTEMPTS) return null;
  return QUERY_FIRST_DELAY_MS * 2 ** (attempt - 1);
}
