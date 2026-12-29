// Readable names for audit-log action codes, entities and detail fields (French via t()).
import { cap } from './api';
import { t } from './i18n';

const ACTIONS: Record<string, () => string> = {
  'bank.ignore': () => t('Bank line ignored'), 'bank.import': () => t('Bank statement imported'), 'bank.ai_suggest': () => t('AI match suggested'), 'bank.ai_read': () => t('Statement read by AI'),
  'exception.ai_summary': () => t('Dispute analysed by AI'), 'report.ai_question': () => t('Question asked to the reports assistant'), 'exception.reply': () => t('Reply sent to the employee'),
  'alert.cleared': () => t('Fuel alert marked normal'), 'alert.confirmed': () => t('Fuel alert marked to follow up'),
  'sage.settings': () => t('Sage codes changed'), 'sage.export': () => t('Sage export downloaded'),
  'batch.approve': () => t('Allocation batch approved'), 'batch.create': () => t('Allocation batch created'),
  'batch.post': () => t('Allocation batch posted'), 'batch.reject': () => t('Allocation batch rejected'),
  'batch.release_hold': () => t('Held allocation line released'), 'batch.submit': () => t('Allocation batch submitted'),
  'company.create': () => t('Company created'), 'contract.set': () => t('Contract price set'),
  'device.enroll': () => t('Phone enrolled'), 'employee.create': () => t('Employee added'),
  'employee.recover': () => t('Employee access recovered'), 'exception.adjustment': () => t('Adjustment requested'),
  'exception.decline': () => t('Exception proposal declined'), 'exception.dispute': () => t('Dispute opened'),
  'exception.propose': () => t('Exception resolution proposed'), 'exception.resolve': () => t('Exception resolved'),
  'funding.approve': () => t('Deposit activated'), 'funding.create': () => t('Funding announced'),
  'funding.match': () => t('Deposit matched to bank'), 'funding.reject': () => t('Funding rejected'),
  login: () => t('Signed in'), 'lot.expire': () => t('Lot expired'),
  'offline.pack': () => t('Offline data downloaded'), 'offline.sync': () => t('Offline sales synced'),
  'pin.failed': () => t('Wrong PIN'), 'recurring.auto_pause': () => t('Recurring benefit paused automatically'),
  'recurring.create': () => t('Recurring benefit created'),
  'recurring.paused': () => t('Recurring benefit paused'), 'recurring.active': () => t('Recurring benefit resumed'),
  'recurring.cancelled': () => t('Recurring benefit cancelled'), 'redemption.authorize': () => t('Fuel request approved'),
  'redemption.bad_signature': () => t('Rejected approval code (bad signature)'), 'redemption.cancel': () => t('Fuel request cancelled'),
  'redemption.complete': () => t('Fuel sale confirmed'), 'redemption.replay': () => t('Reused approval code rejected'),
  'redemption.request': () => t('Fuel request created'), 'refund.approve': () => t('Refund approved'),
  'refund.pay': () => t('Refund paid'), 'refund.reject': () => t('Refund rejected'), 'refund.request': () => t('Refund requested'),
  'shift.close': () => t('Shift closed'), 'shift.open': () => t('Shift opened'), 'station.create': () => t('Station created'),
  'terminal.activate': () => t('Terminal activated'), 'terminal.create': () => t('Terminal created'), 'user.create': () => t('User created'),
  'monitor.receipt_check': () => t('Receipt checked'),
  'offline_limits.lower': () => t('Offline limits lowered'), 'offline_limits.propose': () => t('Higher offline limits proposed'),
  'offline_limits.approve': () => t('Offline limits change approved'), 'offline_limits.reject': () => t('Offline limits change rejected'),
  'offline_limits.cancel': () => t('Offline limits change withdrawn'),
  'settlement.prepare': () => t('Station settlement prepared'), 'settlement.approve': () => t('Station settlement approved'),
  'settlement.pay': () => t('Station settlement paid'), 'settlement.cancel': () => t('Station settlement cancelled'),
  'employee.restrictions': () => t('Driver restrictions changed'), 'company.require_plate': () => t('Vehicle plate requirement changed'),
  'user.disable': () => t('Account disabled'), 'user.enable': () => t('Account enabled'),
  'user.password_reset': () => t('Password reset by an administrator'), 'user.unlock': () => t('Account unlocked'),
  'password.change': () => t('Password changed'), 'password.change_failed': () => t('Wrong current password'),
  'two_step.enable': () => t('Two-step sign-in turned on'), 'two_step.disable': () => t('Two-step sign-in turned off'),
  'two_step.reset': () => t('Two-step sign-in reset'), 'two_step.recovery_codes': () => t('New recovery codes'),
  'login.failed': () => t('Wrong password'),
  'login.locked': () => t('Sign-in locked after wrong attempts'),
  freeze: () => t('Frozen'), unfreeze: () => t('Unfrozen'),
};

const FIELDS: Record<string, () => string> = {
  employee: () => t('Employee'), device: () => t('Phone'), counter: () => t('Counter'), amount: () => t('Amount'),
  grade: () => t('Fuel'), pump: () => t('Pump'), title: () => t('Title'), lines: () => t('Lines'), login: () => t('Login'),
  role: () => t('Role'), name: () => t('Name'), approvalThreshold: () => t('Approval threshold'), address: () => t('Address'),
  terminalId: () => t('Terminal'), reason: () => t('Reason'), reference: () => t('Reference'), code: () => t('Code'),
  label: () => t('Label'), stationId: () => t('Station'), companyId: () => t('Company'), status: () => t('Status'),
  from: () => t('From'), to: () => t('To'), entries: () => t('Entries'), format: () => t('File'), mode: () => t('Detail'),
  journal: () => t('Journal code'), suggestions: () => t('AI suggestions'), source: () => t('File'), rule: () => t('Rule'), suggestion: () => t('AI suggestion'), message: () => t('Message'), question: () => t('Question'), tools: () => t('Reports used'), note: () => t('Note'), sessions_ended: () => t('Devices signed out'), before: () => t('Before'), after: () => t('After'), required: () => t('Required'), other_sessions_ended: () => t('Other devices signed out'),
  periodEnd: () => t('Up to'), found: () => t('Found'), scope: () => t('Scope'), gallons: () => t('Gallons'), net: () => t('Net owed'), sales: () => t('Fuelings'), held: () => t('Held back'), overrides: () => t('Overrides'),
};

export const auditAction = (code: string) => ACTIONS[code]?.() ?? code;
const ENTITIES: Record<string, () => string> = {
  allocation_line: () => t('Allocation line'), bank_statement: () => t('Bank statement'), bank_transaction: () => t('Bank line'),
  fuel_alert: () => t('Fuel alert'), report: () => t('Reports'), sage_settings: () => t('Sage codes'), sage_export: () => t('Sage export'),
  batch: () => t('Allocation batch'), company: () => t('Company'), contract: () => t('Contract price'), employee: () => t('Employee'),
  exception: () => t('Exception'), funding: () => t('Funding'), lot: () => t('Lot'), recurring: () => t('Recurring benefit'),
  redemption: () => t('Fuel request'), refund: () => t('Refund'), shift: () => t('Shift'), station: () => t('Station'),
  terminal: () => t('Terminal'), user: () => t('User'), settlement: () => t('Station settlement'), offline_limits: () => t('Offline limits'),
};

export const auditEntity = (entity: string | null) => (entity ? ENTITIES[entity]?.() ?? cap(entity) : '');

/** "role: co_approver" style JSON → "Rôle : Co approver · Nom : …" */
export function auditDetails(json: string | null): string {
  if (!json) return '';
  try {
    const data = JSON.parse(json);
    if (!data || typeof data !== 'object') return String(data);
    return Object.entries(data).map(([k, v]) => {
      const label = FIELDS[k]?.() ?? k;
      const value = k === 'role' || k === 'grade' || k === 'status' ? cap(String(v)) : typeof v === 'object' ? JSON.stringify(v) : String(v);
      return `${label} : ${value}`;
    }).join(' · ');
  } catch {
    return json;
  }
}
