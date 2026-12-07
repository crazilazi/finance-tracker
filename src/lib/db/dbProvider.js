import * as mssqlProvider from './mssqlProvider';
import { isConnectFailure, retryDelayMs } from '../../utils/dbRetry.mjs';

/**
 * Runs a database operation, trying again when the failure is one that can pass
 * (see utils/dbRetry.mjs). A paused serverless database takes about a minute to
 * wake, so failures to connect are retried for much longer than failed queries.
 */
async function withRetry(operation) {
  const startedAt = Date.now();
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      // Business-rule errors (404/409 etc.) and non-transient SQL errors are final.
      const elapsedMs = Date.now() - startedAt;
      const delayMs = retryDelayMs(error, attempt, elapsedMs);
      if (delayMs === null) {
        if (attempt > 1) console.error(`SQL Server operation failed after ${attempt} attempts over ${Math.round(elapsedMs / 1000)}s:`, error.message);
        throw error;
      }
      const waking = isConnectFailure(error) ? ' (no connection yet: the database may be waking up)' : '';
      console.warn(`SQL Server operation failed (attempt ${attempt}, ${Math.round(elapsedMs / 1000)}s in)${waking}. Retrying in ${delayMs}ms...`, error.message);
      await new Promise(res => setTimeout(res, delayMs));
    }
  }
}

const wrap = (fn) => (...args) => withRetry(() => fn(...args));

export const getExpensesPaginated = wrap(mssqlProvider.getExpensesPaginated);
export const getAnalytics = wrap(mssqlProvider.getAnalytics);
export const getMonthSummary = wrap(mssqlProvider.getMonthSummary);
export const createExpense = wrap(mssqlProvider.createExpense);
export const updateExpense = wrap(mssqlProvider.updateExpense);
export const deleteExpense = wrap(mssqlProvider.deleteExpense);
export const setExpensesPaid = wrap(mssqlProvider.setExpensesPaid);
export const bulkSyncExpenses = wrap(mssqlProvider.bulkSyncExpenses);
export const verifyOrCreateUser = wrap(mssqlProvider.verifyOrCreateUser);

export const getUserSettings = wrap(mssqlProvider.getUserSettings);
export const getSessionState = wrap(mssqlProvider.getSessionState);
export const getSessionVersion = wrap(mssqlProvider.getSessionVersion);
export const bumpSessionVersion = wrap(mssqlProvider.bumpSessionVersion);
export const revokeSession = wrap(mssqlProvider.revokeSession);
export const saveUserSettings = wrap(mssqlProvider.saveUserSettings);
export const isUnlockGrantRevoked = wrap(mssqlProvider.isUnlockGrantRevoked);
export const revokeUnlockGrant = wrap(mssqlProvider.revokeUnlockGrant);
export const reservePinAttempt = wrap(mssqlProvider.reservePinAttempt);
export const listPasskeys = wrap(mssqlProvider.listPasskeys);
export const getPasskeyCredentials = wrap(mssqlProvider.getPasskeyCredentials);
export const savePasskeyChallenge = wrap(mssqlProvider.savePasskeyChallenge);
export const consumePasskeyChallenge = wrap(mssqlProvider.consumePasskeyChallenge);
export const addPasskey = wrap(mssqlProvider.addPasskey);
export const touchPasskey = wrap(mssqlProvider.touchPasskey);
export const deletePasskey = wrap(mssqlProvider.deletePasskey);
export const listPushSubscriptions = wrap(mssqlProvider.listPushSubscriptions);
export const savePushSubscription = wrap(mssqlProvider.savePushSubscription);
export const deletePushSubscription = wrap(mssqlProvider.deletePushSubscription);
export const getPushTargets = wrap(mssqlProvider.getPushTargets);
export const getPushUsers = wrap(mssqlProvider.getPushUsers);
export const recordPushResults = wrap(mssqlProvider.recordPushResults);
export const getPushSentKeys = wrap(mssqlProvider.getPushSentKeys);
export const addPushSentKeys = wrap(mssqlProvider.addPushSentKeys);
export const pushFingerprint = mssqlProvider.pushFingerprint;
export const lockPinAttempts = wrap(mssqlProvider.lockPinAttempts);
export const resetPinAttempts = wrap(mssqlProvider.resetPinAttempts);

export const getTypes = wrap(mssqlProvider.getTypes);
export const getCategoryNameList = wrap(mssqlProvider.getCategoryNameList);
export const getCategories = wrap(mssqlProvider.getCategories);
export const createCategory = wrap(mssqlProvider.createCategory);
export const updateCategory = wrap(mssqlProvider.updateCategory);
export const deleteCategory = wrap(mssqlProvider.deleteCategory);
export const mergeCategories = wrap(mssqlProvider.mergeCategories);

export const getBackupData = wrap(mssqlProvider.getBackupData);
export const getAccountCounts = wrap(mssqlProvider.getAccountCounts);
export const restoreUserBackup = wrap(mssqlProvider.restoreUserBackup);
export const getExpenseHistory = wrap(mssqlProvider.getExpenseHistory);
export const getDeletedExpenses = wrap(mssqlProvider.getDeletedExpenses);
export const restoreDeletedExpense = wrap(mssqlProvider.restoreDeletedExpense);
export const getImportRules = wrap(mssqlProvider.getImportRules);
export const saveImportRule = wrap(mssqlProvider.saveImportRule);
export const deleteImportRule = wrap(mssqlProvider.deleteImportRule);
export const getGoals = wrap(mssqlProvider.getGoals);
export const createGoal = wrap(mssqlProvider.createGoal);
export const updateGoal = wrap(mssqlProvider.updateGoal);
export const deleteGoal = wrap(mssqlProvider.deleteGoal);

export const getLoans = wrap(mssqlProvider.getLoans);
export const createLoan = wrap(mssqlProvider.createLoan);
export const updateLoan = wrap(mssqlProvider.updateLoan);
export const deleteLoan = wrap(mssqlProvider.deleteLoan);
export const addPrepayment = wrap(mssqlProvider.addPrepayment);
export const deletePrepayment = wrap(mssqlProvider.deletePrepayment);
export const saveRateChange = wrap(mssqlProvider.saveRateChange);
export const deleteRateChange = wrap(mssqlProvider.deleteRateChange);
export const getBudgetHistory = wrap(mssqlProvider.getBudgetHistory);
export const saveBudgetStep = wrap(mssqlProvider.saveBudgetStep);
export const deleteBudgetStep = wrap(mssqlProvider.deleteBudgetStep);
export const getNetWorth = wrap(mssqlProvider.getNetWorth);
export const createNetWorthAccount = wrap(mssqlProvider.createNetWorthAccount);
export const updateNetWorthAccount = wrap(mssqlProvider.updateNetWorthAccount);
export const deleteNetWorthAccount = wrap(mssqlProvider.deleteNetWorthAccount);
export const saveNetWorthBalance = wrap(mssqlProvider.saveNetWorthBalance);
export const deleteNetWorthBalance = wrap(mssqlProvider.deleteNetWorthBalance);

export const getReminders = wrap(mssqlProvider.getReminders);
