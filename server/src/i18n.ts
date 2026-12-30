/**
 * Response-time translation of user-facing API text.
 *
 * Messages stay in English in the code (and in the database); the error handler and a serialization hook
 * translate them for the language the client asks for with the `x-lang` header. French is the default:
 * only `x-lang: en` gets English. Unknown messages fall back to the English text.
 */

export type Lang = 'fr' | 'en';

type Headers = Record<string, string | string[] | undefined>;

export function requestLang(headers: Headers | undefined): Lang {
  const raw = headers?.['x-lang'];
  const v = (Array.isArray(raw) ? raw[0] : raw)?.trim().toLowerCase();
  return v === 'en' ? 'en' : 'fr';
}

// ----------------------------------------------------------------------------- vocabulary

type Gender = 'm' | 'f';

/** Status codes as French adjectives, [masculine, feminine]. */
const STATUS: Record<string, [string, string]> = {
  draft: ['à l’état de brouillon', 'à l’état de brouillon'],
  pending_approval: ['en attente d’approbation', 'en attente d’approbation'],
  posted: ['comptabilisé', 'comptabilisée'],
  rejected: ['rejeté', 'rejetée'],
  approved: ['approuvé', 'approuvée'],
  requested: ['demandé', 'demandée'],
  paid: ['payé', 'payée'],
  awaiting_bank: ['en attente du virement bancaire', 'en attente du virement bancaire'],
  matched: ['rapproché', 'rapprochée'],
  unmatched: ['non rapproché', 'non rapprochée'],
  ignored: ['ignoré', 'ignorée'],
  active: ['actif', 'active'],
  frozen: ['bloqué', 'bloquée'],
  inactive: ['inactif', 'inactive'],
  disabled: ['désactivé', 'désactivée'],
  retired: ['retiré', 'retirée'],
  expired: ['expiré', 'expirée'],
  revoked: ['révoqué', 'révoquée'],
  pending: ['en attente', 'en attente'],
  completed: ['terminé', 'terminée'],
  cancelled: ['annulé', 'annulée'],
  open: ['ouvert', 'ouverte'],
  proposed: ['proposé', 'proposée'],
  resolved: ['résolu', 'résolue'],
  ready: ['prêt', 'prête'],
  held: ['retenu', 'retenue'],
  closed: ['clôturé', 'clôturée'],
  accepted: ['accepté', 'acceptée'],
  paused: ['suspendu', 'suspendue'],
  prepared: ['préparé', 'préparé'],
};
const status = (s: string, g: Gender) => STATUS[s]?.[g === 'm' ? 0 : 1] ?? s;

/** Fuel grades with their French article. */
const GRADE: Record<string, string> = { diesel: 'le diesel', premium_diesel: 'le diesel premium', gasoline: 'la gazoline' };
const gradeWithArticle = (g: string) => GRADE[g] ?? g;
const gradeName = (g: string) => (g === 'gasoline' ? 'gazoline' : g === 'premium_diesel' ? 'diesel premium' : g);

const ROLE: Record<string, string> = {
  dist_admin: 'administrateur du distributeur',
  dist_treasury: 'trésorerie du distributeur',
  dist_approver: 'approbateur du distributeur',
  co_preparer: 'préparateur de l’entreprise',
  co_approver: 'approbateur de l’entreprise',
  st_manager: 'gérant de station',
  st_attendant: 'pompiste',
  employee: 'employé',
};

/** Things that can be "not found" (see errors.notFound). */
const NOUN: Record<string, string> = {
  Refund: 'Remboursement',
  Lot: 'Lot',
  'Allocation batch': 'Liste de dotations',
  'Price change': 'Changement de prix',
  Correction: 'Correction',
  Notification: 'Notification',
  'Allocation line': 'Ligne de dotation',
  'Recurring allocation': 'Dotation récurrente',
  'Activation code': 'Code d’activation',
  Employee: 'Employé',
  'Bank line': 'Ligne bancaire',
  'Sage export': 'Export Sage',
  Alert: 'Alerte',
  Redemption: 'Transaction carburant',
  Fueling: 'Plein',
  Shift: 'Poste',
  Feedback: 'Avis',
  Exception: 'Exception',
  Company: 'Entreprise',
  Station: 'Station',
  Settlement: 'Règlement',
  Change: 'Modification',
  'Funding request': 'Demande de financement',
  company: 'Entreprise',
  employee: 'Employé',
  station: 'Station',
  terminal: 'Terminal',
  lot: 'Lot',
};

/** Subjects of "<X> is <status>" messages: [French subject with article, gender]. */
const SUBJECT: Record<string, [string, Gender]> = {
  Refund: ['Le remboursement', 'm'],
  Batch: ['La liste de dotations', 'f'],
  Funding: ['Le financement', 'm'],
  'Bank line': ['La ligne bancaire', 'f'],
  Request: ['La demande', 'f'],
  'This request': ['Cette demande', 'f'],
  Exception: ['L’exception', 'f'],
  company: ['L’entreprise', 'f'],
  employee: ['L’employé', 'm'],
  station: ['La station', 'f'],
  terminal: ['Le terminal', 'm'],
  lot: ['Le lot', 'm'],
};

// ----------------------------------------------------------------------------- error messages

const EXACT: Record<string, string> = {
  // errors.ts defaults, app.ts
  'Not allowed': 'Action non autorisée',
  'A record with these details already exists': 'Un enregistrement identique existe déjà',
  'Unexpected error': 'Erreur inattendue. Veuillez réessayer.',
  'No such endpoint': 'Ressource introuvable',
  'The demo server was busy and nothing was saved. Please try again.':
    'Le serveur de démonstration était occupé et rien n’a été enregistré. Veuillez réessayer.',

  // auth.ts
  'Other company data is not accessible': 'Vous n’avez pas accès aux données d’une autre entreprise',
  'Invalid login or password': 'Identifiant ou mot de passe invalide',
  'This device is not a registered terminal. Activate it with your station’s code, then sign in.':
    'Cet appareil n’est pas un terminal enregistré. Activez-le avec le code d’activation de votre station, puis connectez-vous.',
  'This terminal is frozen': 'Ce terminal est bloqué',
  'No employee profile': 'Aucun profil employé associé à ce compte',
  'Device id required': 'Identifiant de l’appareil requis',
  'This account is bound to another phone. Ask your company admin for recovery.':
    'Ce compte est associé à un autre téléphone. Demandez une récupération assistée à l’administrateur de votre entreprise.',
  'Sign in required': 'Veuillez vous connecter',
  'Session expired': 'Session expirée. Veuillez vous reconnecter.',

  // offline.ts
  'This is not an ALFA approval code': 'Ce code n’est pas un code d’approbation ALFA',
  'Unreadable approval code': 'Code d’approbation illisible',
  'Malformed approval code': 'Code d’approbation non valide',
  'Device key must be an EC P-256 public key': 'La clé de l’appareil doit être une clé publique EC P-256',
  'Invalid device public key': 'Clé publique de l’appareil invalide',
  'Not an ALFA station code': 'Ce code n’est pas un code de station ALFA',

  // ledger.ts
  'Journal entry needs at least two non-zero lines': 'Une écriture doit comporter au moins deux lignes non nulles',
  'Entry to reverse not found': 'Écriture à contre-passer introuvable',
  'Insufficient balance': 'Solde insuffisant',

  // refunds.ts
  'Amount must be positive': 'Le montant doit être positif',
  'Maker-checker: the approver cannot also record the payout':
    'Double validation : vous ne pouvez pas enregistrer le versement d’un remboursement que vous avez approuvé.',

  // allocation.ts
  'Add at least one employee': 'Ajoutez au moins un employé',
  'Amounts must be positive': 'Les montants doivent être positifs',
  'Company is frozen': 'L’entreprise est bloquée',
  'No lines are ready to post': 'Aucune ligne n’est prête à être comptabilisée',
  'Maker-checker: the preparer cannot approve their own batch':
    'Double validation : vous ne pouvez pas approuver une liste de dotations que vous avez préparée.',
  'Line is not held': 'Cette ligne n’est pas retenue pour vérification',
  'Only a posted (approved) batch can become recurring':
    'Seule une liste de dotations comptabilisée peut être rendue récurrente',
  'Day of month must be 1–28': 'Le jour du mois doit être compris entre 1 et 28',

  // admin.ts
  'Only diesel and gasoline are sold': 'Seuls le diesel et la gazoline sont vendus',
  'Part of this balance is set aside for another fuel by the company': 'Une partie de ce solde est réservée par l’entreprise à un autre carburant',
  'Choose the fuel for an allocation in gallons': 'Choisissez le carburant pour une allocation en gallons',
  'Say why the price changes (e.g. the official price from 6:00)': 'Indiquez pourquoi le prix change (ex. prix officiel à partir de 6 h)',
  'Unreadable date and time': 'Date et heure illisibles',
  'No company has a price for this fuel yet': 'Aucune entreprise n’a encore de prix pour ce carburant',
  'Only a change not yet applied can be cancelled': 'Seule une modification pas encore appliquée peut être annulée',
  'Only diesel, premium diesel and gasoline are sold': 'Seuls le diesel, le diesel premium et la gazoline sont vendus',
  'Price must be positive': 'Le prix doit être positif',
  'Create employees through the employee roster': 'Créez les employés depuis l’écran Employés de l’entreprise',
  'Company required': 'Veuillez sélectionner une entreprise',
  'Station required': 'Veuillez sélectionner une station',
  'Valid phone number required': 'Veuillez saisir un numéro de téléphone valide',
  'Password is incorrect': 'Mot de passe incorrect',
  'Invalid PIN key': 'Clé du code PIN invalide',
  'Enroll from the phone this wallet is bound to': 'Effectuez l’inscription depuis le téléphone associé à ce portefeuille',
  'A phone is already enrolled. Ask your company admin for assisted recovery.':
    'Un téléphone est déjà associé à ce compte. Demandez une récupération assistée à l’administrateur de votre entreprise.',
  'Cannot freeze that': 'Cet élément ne peut pas être bloqué',

  // bank.ts
  'Statement needs a header row and at least one line': 'Le relevé doit contenir une ligne d’en-tête et au moins une ligne d’opération',
  'Statement needs at least "reference" and "amount" columns':
    'Le relevé doit contenir au moins une colonne « Référence » et une colonne « Montant » (ou « Crédit »)',

  // bank-ai.ts
  'AI suggestions are not set up on this server yet': 'Les suggestions IA ne sont pas encore activées sur ce serveur',
  'The AI service did not answer. Try again, or match the line by hand.': 'Le service d’IA n’a pas répondu. Réessayez ou rapprochez la ligne manuellement.',

  // statement-ai.ts
  'The AI service could not read this statement. Try again, or export it from the bank as Excel or CSV.':
    'Le service d’IA n’a pas pu lire ce relevé. Réessayez, ou exportez-le de la banque en Excel ou en CSV.',
  'This file is not a PDF': 'Ce fichier n’est pas un PDF',
  'This statement is too long for AI reading. Split it by month and try again.': 'Ce relevé est trop long pour la lecture par IA. Découpez-le par mois et réessayez.',

  // fuel-alerts.ts
  'This alert has already been reviewed': 'Cette alerte a déjà été examinée',

  // dispute-ai.ts
  'The AI service did not answer. Try again, or handle the dispute by hand.': 'Le service d’IA n’a pas répondu. Réessayez, ou traitez la contestation manuellement.',
  'Only disputes have a summary and replies': 'Seules les contestations ont un résumé et des réponses',

  // reports-ai.ts
  'The AI service did not answer. Try again, or use the reports.': 'Le service d’IA n’a pas répondu. Réessayez, ou consultez les rapports.',
  'The question took too long to answer. Try a narrower question (one company or one month).': 'La question a pris trop de temps. Essayez une question plus précise (une entreprise ou un mois).',

  // dashboard.ts
  'Choose a period of at most 400 days': 'Choisissez une période de 400 jours au maximum',
  'Choose 3, 6 or 12 months': 'Choisissez 3, 6 ou 12 mois',
  'Choose 12 or 24 months': 'Choisissez 12 ou 24 mois',
  'Use at least 10 characters': 'Utilisez au moins 10 caractères',
  'Use at most 200 characters': 'Utilisez au plus 200 caractères',
  'Use at least 8 characters': 'Utilisez au moins 8 caractères',
  'This password is too easy to guess': 'Ce mot de passe est trop facile à deviner',
  'Do not use your login in your password': 'N’utilisez pas votre identifiant dans votre mot de passe',
  'Choose a password different from the current one': 'Choisissez un mot de passe différent de l’actuel',
  'Your current password is incorrect': 'Votre mot de passe actuel est incorrect',
  'Unknown station': 'Station inconnue',
  'Limits must be more than zero': 'Les plafonds doivent être supérieurs à zéro',
  'The limit per fill-up cannot be more than the daily limit': 'Le plafond par plein ne peut pas dépasser le plafond journalier',
  'The daily limit cannot be more than the monthly limit': 'Le plafond journalier ne peut pas dépasser le plafond mensuel',
  'Enter the plate as letters and digits': 'Saisissez la plaque en lettres et chiffres',
  'This driver has no vehicle plate on file. The company must add one before fueling.': 'Aucune plaque n’est enregistrée pour ce chauffeur. L’entreprise doit en ajouter une avant le plein.',
  'This driver is not allowed this fuel type': 'Ce chauffeur n’a pas droit à ce carburant',
  'This driver is not allowed to fuel at this station': 'Ce chauffeur n’a pas le droit de faire le plein dans cette station',
  'Over this driver’s limit per fill-up': 'Au-delà du plafond par plein de ce chauffeur',
  'Over this driver’s daily limit': 'Au-delà du plafond journalier de ce chauffeur',
  'Over this driver’s monthly limit': 'Au-delà du plafond mensuel de ce chauffeur',
  'Choose your own password to continue': 'Choisissez votre propre mot de passe pour continuer',
  'The file needs a header row with at least a name column and a phone column': 'Le fichier doit avoir une ligne d’en-tête avec au moins une colonne nom et une colonne téléphone',
  'The file has no rows under the header': 'Le fichier n’a aucune ligne sous l’en-tête',
  'Import at most 2,000 drivers at a time': 'Importez au plus 2 000 chauffeurs à la fois',
  'Choose a rating from 1 to 5': 'Choisissez une note de 1 à 5',
  'Only the driver rates a fueling': 'Seul le chauffeur note un plein',
  'Rate a fueling once it is completed': 'Notez un plein une fois qu’il est terminé',
  'Only station staff rate a shift': 'Seul le personnel de la station note un poste',
  'Rate a shift once it is closed': 'Notez un poste une fois qu’il est clôturé',
  'Unknown feedback type': 'Type d’avis inconnu',
  'You already rated this': 'Vous avez déjà donné votre avis',
  'The end date is before the start date': 'La date de fin est avant la date de début',
  'Enter the figures as positive numbers': 'Saisissez les chiffres en nombres positifs',
  'This version of the app is too old. Install the update to continue': 'Cette version de l’application est trop ancienne. Installez la mise à jour pour continuer',
  'Ask another administrator to change your own account': 'Demandez à un autre administrateur de modifier votre propre compte',
  'Keep at least one active administrator': 'Gardez au moins un administrateur actif',
  'Set up two-step sign-in to continue': 'Activez la connexion en deux étapes pour continuer',
  'That code is not right. Check the time on your phone and try the newest code.': 'Ce code n’est pas bon. Vérifiez l’heure de votre téléphone et essayez le code le plus récent.',
  'This sign-in took too long. Enter your password again.': 'Cette connexion a pris trop de temps. Saisissez de nouveau votre mot de passe.',
  'Two-step sign-in is not available for this account': 'La connexion en deux étapes n’est pas disponible pour ce compte',
  'Two-step sign-in is already on': 'La connexion en deux étapes est déjà activée',
  'Two-step sign-in is off': 'La connexion en deux étapes est désactivée',
  'Start the set-up again': 'Recommencez la configuration',
  'Two-step sign-in is required for your account': 'La connexion en deux étapes est obligatoire pour votre compte',
  'Ask another administrator to reset your own two-step sign-in': 'Demandez à un autre administrateur de réinitialiser votre connexion en deux étapes',
  'Signed out after an hour without activity. Sign in again.': 'Déconnecté après une heure d’inactivité. Reconnectez-vous.',
  'This activation code has expired. Ask the distributor for a new one.': 'Ce code d’activation a expiré. Demandez-en un nouveau au distributeur.',
  'That point is outside Haiti. Check the latitude and longitude.': 'Ce point est hors d’Haïti. Vérifiez la latitude et la longitude.',
  'Use a month like 2026-09': 'Indiquez un mois au format 2026-09',
  'You cannot enter sales for a future month': 'Impossible de saisir les ventes d’un mois à venir',
  'Enter the gallons sold for at least one fuel': 'Saisissez les gallons vendus pour au moins un carburant',
  'Enter gallons as a number of 0 or more': 'Saisissez les gallons sous forme de nombre supérieur ou égal à 0',
  'Enter the amount as a number of 0 or more': 'Saisissez le montant sous forme de nombre supérieur ou égal à 0',
  'The sheet needs a month column and either a gallons column or diesel and gazoline columns': 'Le fichier doit avoir une colonne mois et une colonne gallons, ou des colonnes diesel et gazoline',
  'Add a station column so each line can be matched to a station': 'Ajoutez une colonne station pour rattacher chaque ligne à une station',

  // sage.ts
  'Journal code: 1 to 6 letters or digits': 'Code journal : 1 à 6 lettres ou chiffres',
  'Account codes: 1 to 13 letters or digits': 'Numéros de compte : 1 à 13 lettres ou chiffres',
  'Customer codes: 1 to 17 letters or digits': 'Comptes tiers : 1 à 17 lettres ou chiffres',
  'Analytic sections: up to 13 letters or digits': 'Sections analytiques : 13 lettres ou chiffres au maximum',
  'Choose a start date on or before the end date': 'Choisissez une date de début antérieure ou égale à la date de fin',
  'Nothing to export for this period': 'Rien à exporter pour cette période',

  // spreadsheet.ts
  'This Excel file is damaged or not an .xlsx workbook': 'Ce fichier Excel est endommagé ou n’est pas un classeur .xlsx',
  'This Excel file uses an unsupported compression': 'Ce fichier Excel utilise une compression non prise en charge',
  'This Excel file has no worksheet': 'Ce fichier Excel ne contient aucune feuille',
  'Old Excel format (.xls): open it in Excel and save it as .xlsx or CSV, then upload again':
    'Ancien format Excel (.xls) : ouvrez-le dans Excel, enregistrez-le en .xlsx ou en CSV, puis téléversez-le de nouveau',

  // redemption.ts
  'Attendant must be signed in on a station terminal': 'Le pompiste doit être connecté sur un terminal de station',
  'Terminal is frozen': 'Le terminal est bloqué',
  'Station is frozen': 'La station est bloquée',
  'Another attendant has an open shift on this terminal': 'Un autre pompiste a déjà un poste ouvert sur ce terminal',
  'No open shift on this terminal': 'Aucun poste ouvert sur ce terminal',
  'Only the shift attendant can close it': 'Seul le pompiste de ce poste peut le clôturer',
  'Complete or cancel open redemption requests before closing':
    'Terminez ou annulez les demandes en cours avant de clôturer le poste',
  'Request belongs to another terminal': 'Cette demande appartient à un autre terminal',
  'Give either gallons or an amount': 'Indiquez soit un nombre de gallons, soit un montant',
  'Quantity must be positive': 'La quantité doit être positive',
  'Pump number required': 'Numéro de pompe requis',
  'Open your shift first': 'Ouvrez d’abord votre poste',
  'Wallet locked after too many wrong PINs': 'Portefeuille verrouillé après trop de codes PIN incorrects',
  'This approval was made for a different request': 'Cette approbation concerne une autre demande',
  'Approval code is too old. Ask the employee to scan the QR again.':
    'Le code d’approbation est trop ancien. Demandez à l’employé de scanner à nouveau le code QR.',
  'Approval code is not from this employee’s registered phone':
    'Le code d’approbation ne provient pas du téléphone enregistré de cet employé',
  'This approval code was already used': 'Ce code d’approbation a déjà été utilisé',
  'This fuel wallet is frozen': 'Ce portefeuille carburant est bloqué',
  'This company’s program is frozen': 'Le programme de cette entreprise est bloqué',
  'Wallet locked after too many wrong PINs. The company admin must do assisted recovery.':
    'Portefeuille verrouillé après trop de codes PIN incorrects. L’administrateur de l’entreprise doit effectuer une récupération assistée.',
  'Station is not accepting redemptions': 'La station n’accepte pas de transactions pour le moment',
  'The price changed since the phone last synced. Connect the phone once and try again.':
    'Le prix a changé depuis la dernière synchronisation du téléphone. Connectez le téléphone à Internet, puis réessayez.',
  'Request already used': 'Cette demande a déjà été utilisée',
  'Cannot dispense more than the employee approved': 'Impossible de servir plus que ce que l’employé a approuvé',
  'Not your request': 'Cette demande ne vous est pas attribuée',

  // station-offline.ts
  'Offline mode is only available on a registered station terminal':
    'Le mode hors ligne n’est disponible que sur un terminal de station enregistré',
  'This terminal or station is frozen': 'Ce terminal ou cette station est bloqué(e)',
  'Invalid timestamp in offline sale': 'Horodatage invalide pour une vente hors ligne',

  // exceptions.ts
  'Only completed fuelings can be disputed': 'Seuls les pleins terminés peuvent être contestés',
  'A dispute is already open for this fueling': 'Une contestation est déjà ouverte pour ce plein',
  'Variance can only be explained and accepted': 'Un écart ne peut être que justifié puis accepté',
  'SMS goes to drivers: choose drivers to send it by SMS': 'Les SMS vont aux chauffeurs : choisissez les chauffeurs pour l’envoyer par SMS',
  'Unknown kind of notification': 'Type de notification inconnu',
  'This kind of notification cannot be sent from this account': 'Ce type de notification ne peut pas être envoyé depuis ce compte',
  'Give the notification a title': 'Donnez un titre à la notification',
  'The end must be after the start': 'La fin doit être après le début',
  'Choose drivers of your own company': 'Choisissez des chauffeurs de votre propre entreprise',
  'Choose who receives it': 'Choisissez les destinataires',
  'Unknown company': 'Entreprise inconnue',
  'Choose the station': 'Choisissez la station',
  'This station is already marked closed': 'Cette station est déjà marquée fermée',
  'This station is not marked closed': 'Cette station n’est pas marquée fermée',
  'Already withdrawn': 'Déjà retirée',
  'Only this station’s manager can authorize this': 'Seul le gérant de cette station peut autoriser ceci',
  'Only a completed fueling can be corrected': 'Seul un plein terminé peut être corrigé',
  'Say what happened (e.g. tank full at 18 gallons)': 'Dites ce qui s’est passé (ex. réservoir plein à 18 gallons)',
  'Enter the gallons that actually went in: less than what was recorded': 'Saisissez les gallons réellement entrés : moins que ce qui a été enregistré',
  'A correction must be asked for within 24 hours of the fueling': 'Une correction doit être demandée dans les 24 heures suivant le plein',
  'This fueling already has a correction': 'Ce plein a déjà une correction',
  'Nothing left to give back on this fueling': 'Plus rien à rendre sur ce plein',
  'This correction is no longer waiting': 'Cette correction n’est plus en attente',
  'Maker-checker: the person who asked for a correction cannot approve it': 'Double contrôle : la personne qui a demandé une correction ne peut pas l’approuver',
  'Only the station manager can authorize a correction': 'Seul le gérant de la station peut autoriser une correction',
  'A fuel correction is waiting for the manager. Have it approved or cancel it before closing.': 'Une correction de carburant attend le gérant. Faites-la approuver ou annulez-la avant de clôturer.',
  'Reversal must be within the amount charged': 'Le montant contre-passé ne peut pas dépasser le montant débité',
  'Disputes are reversed or rejected': 'Une contestation se règle par une contre-passation ou un rejet',
  'Offline exceptions are acknowledged with a note': 'Une exception hors ligne se clôt par une prise d’acte, avec une note',
  'Adjustments are proposed at creation': 'Un ajustement est proposé dès sa création',
  'Nothing proposed yet': 'Aucune proposition pour le moment',
  'Maker-checker: the proposer cannot approve their own proposal':
    'Double validation : vous ne pouvez pas approuver votre propre proposition.',
  'Reversal exceeds the amount charged': 'La contre-passation dépasse le montant débité',

  // offline-limits.ts
  'Bandari has turned offline mode off for this station': 'Bandari a désactivé le mode hors ligne pour cette station',
  'A limit is out of range': 'Une limite est hors des bornes autorisées',
  'The limit per sale cannot be more than the limit per driver': 'La limite par vente ne peut pas dépasser la limite par chauffeur',
  'The limit per driver cannot be more than the terminal limit': 'La limite par chauffeur ne peut pas dépasser la limite du terminal',
  'Say why the limits change': 'Indiquez pourquoi les limites changent',
  'A change to these limits is already waiting for approval': 'Une modification de ces limites attend déjà une approbation',
  'Network limits cannot be left empty': 'Les limites du réseau ne peuvent pas rester vides',
  'Nothing changed': 'Rien n’a changé',
  'This change is no longer waiting for approval': 'Cette modification n’attend plus d’approbation',
  'Maker-checker: the person who proposed a change cannot approve it':
    'Double validation : la personne qui a proposé une modification ne peut pas l’approuver.',
  'The limits changed since this was proposed. Reject it and propose it again.':
    'Les limites ont changé depuis cette proposition. Rejetez-la et proposez-la à nouveau.',
  'Only the person who proposed a change can withdraw it': 'Seule la personne qui a proposé une modification peut la retirer',
  'Over the offline limit per sale': 'Au-delà de la limite hors ligne par vente',
  'More offline sales for this driver than allowed between syncs': 'Plus de ventes hors ligne pour ce chauffeur que permis entre deux synchronisations',
  'Over the offline limit per driver between syncs': 'Au-delà de la limite hors ligne par chauffeur entre deux synchronisations',
  'Over the terminal’s offline limit between syncs': 'Au-delà de la limite hors ligne du terminal entre deux synchronisations',
  'Sold after the offline pack expired': 'Vendu après l’expiration du pack hors ligne',

  // monitoring.ts
  'Enter the code printed on the receipt': 'Saisissez le code imprimé sur le reçu',

  // settlement.ts
  'Invalid date': 'Date invalide',
  'A settlement cannot end in the future': 'Un règlement ne peut pas se terminer dans le futur',
  'Explain why held fuelings are included': 'Expliquez pourquoi des pleins retenus sont inclus',
  'This station already has a settlement waiting for approval': 'Cette station a déjà un règlement en attente d’approbation',
  'Only held fuelings can be included as an override': 'Seuls les pleins retenus peuvent être inclus par dérogation',
  'Nothing to settle for this station and date': 'Rien à régler pour cette station à cette date',
  'Maker-checker: the person who prepared a settlement cannot approve it':
    'Double validation : la personne qui a préparé un règlement ne peut pas l’approuver.',
  'Something changed since this settlement was prepared (a dispute, a review or a refund). Cancel it and prepare it again.':
    'Quelque chose a changé depuis la préparation de ce règlement (une contestation, une vérification ou un remboursement). Annulez-le et préparez-le à nouveau.',
  'Enter the payment reference': 'Saisissez la référence du paiement',
  'Only an approved settlement can be marked paid': 'Seul un règlement approuvé peut être marqué payé',
  'Maker-checker: the approver cannot also record the payment':
    'Double validation : l’approbateur ne peut pas aussi enregistrer le paiement.',
  'Give a reason': 'Indiquez un motif',

  // funding.ts
  'Imported bank line amount differs from the expected amount':
    'Le montant de la ligne bancaire importée ne correspond pas au montant attendu',
  'Maker-checker: the person who matched the deposit cannot activate it':
    'Double validation : vous ne pouvez pas activer un dépôt que vous avez rapproché.',
};

type Rule = [RegExp, (...groups: string[]) => string];

/** Templated messages. Order matters: specific patterns first. */
const RULES: Rule[] = [
  [/^Too many failed attempts\. Try again in (.+?) minute\(s\)\.$/, (n) => `Trop de tentatives échouées. Réessayez dans ${n} minute(s).`],
  // auth.ts
  [/^Requires role: (.+)$/, (roles) => `Rôle requis : ${roles.split(' or ').map((r) => ROLE[r] ?? r).join(' ou ')}`],
  [/^This terminal belongs to (.+)\. Sign in with an attendant account for (.+), or activate this device for your own station\.$/,
    (s1, s2) => `Ce terminal appartient à ${s1}. Connectez-vous avec un compte pompiste de ${s2}, ou activez cet appareil pour votre propre station.`],

  // redemption.ts
  [/^Wrong PIN \((-?\d+) tries left\)\. Ask the employee to try again\.$/,
    (n) => `Code PIN incorrect (${n} ${Number(n) > 1 ? 'essais restants' : 'essai restant'}). Demandez à l’employé de réessayer.`],
  [/^No (\w+) price for this company yet$/, (g) => `Pas encore de prix pour ${gradeWithArticle(g)} pour cette entreprise`],
  [/^Your company has no (\w+) price yet$/, (g) => `Votre entreprise n’a pas encore de prix pour ${gradeWithArticle(g)}`],

  // settlement.ts
  [/^This settlement is (\w+)$/, (st) => `Ce règlement est ${status(st, 'm')}`],

  // funding.ts
  [/^No active (\w+) contract price for this company$/, (g) => `Cette entreprise n’a pas de prix contractuel actif pour ${gradeWithArticle(g)}`],
  [/^Funding is (\w+); it must be matched first$/, (s) => `Le financement est ${status(s, 'm')} ; il doit d’abord être rapproché`],
  [/^Bank amount (\S+) does not equal expected (\S+)$/, (a, b) => `Le montant bancaire (${a}) ne correspond pas au montant attendu (${b})`],
  [/^Bank reference already matched to (.+)$/, (ref) => `Cette référence bancaire est déjà rapprochée de ${ref}`],
  [/^Bank line (.+) is (\w+)$/, (ref, s) => `La ligne bancaire ${ref} est ${status(s, 'f')}`],

  // refunds.ts
  [/^Only (\S+) (\S+) of (.+) is unallocated$/, (amt, ccy, lot) => `Le solde non alloué du lot ${lot} n’est que de ${amt} ${ccy}`],

  // allocation.ts
  [/^Employee (.+) not in company$/, (id) => `L’employé ${id} n’appartient pas à cette entreprise`],
  [/^(.+) appears twice in the batch$/, (name) => `${name} figure deux fois dans la liste de dotations`],

  // ledger.ts
  [/^Invalid journal line on (.+)$/, (a) => `Ligne d’écriture invalide sur le compte ${a}`],
  [/^Entry is unbalanced for (.+) by (\S+)$/, (key, diff) => `L’écriture est déséquilibrée de ${diff} pour ${key}`],
  [/^Insufficient balance in (.+)$/, (a) => `Solde insuffisant sur le compte ${a}`],

  // "<thing> is <status>" (refunds, allocation, bank, redemption, exceptions, funding, admin freezes)
  [new RegExp(`^(${Object.keys(SUBJECT).join('|')}) is ([a-z_]+)$`), (subj, s) => {
    const [fr, g] = SUBJECT[subj];
    return `${fr} est ${status(s, g)}`;
  }],
  // allocation.ts: "<employee name> is <status>"
  [/^(.+) is ([a-z_]+)$/, (name, s) => `Le compte de ${name} est ${status(s, 'm')}`],

  // errors.notFound
  [/^(.+) not found$/, (what) => `${NOUN[what] ?? what} introuvable`],
  [/^No Sage account for ledger account (.+)$/, (a) => `Aucun compte Sage pour le compte du grand livre ${a}`],
];

function translate(message: string, exact: Record<string, string>, rules: Rule[]): string | undefined {
  const hit = exact[message];
  if (hit !== undefined) return hit;
  for (const [re, fn] of rules) {
    const m = re.exec(message);
    if (m) return fn(...m.slice(1));
  }
  return undefined;
}

/** Translates an API error message. Unknown messages are returned unchanged (English). */
export function localize(message: string, lang: Lang): string {
  if (lang === 'en' || typeof message !== 'string') return message;
  return frenchNumbers(translate(message, EXACT, RULES) ?? message);
}

/** English-formatted amounts in a French message ("2,000.00 HTG", "3.5 gal") become "2 000,00 HTG", "3,5 gal". */
export function frenchNumbers(text: string): string {
  return text.replace(/\b(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?=\s?(?:HTG|gal)\b)/g, (_m, int: string, dec?: string) =>
    int.replace(/,/g, '\u202f') + (dec ? `,${dec}` : ''));
}

// ----------------------------------------------------------------------------- validation (zod) messages

const ZOD_EXACT: Record<string, string> = {
  'Too many entries': 'Trop d’éléments',
  'Use at least 10 characters': 'Utilisez au moins 10 caractères',
  'Use at most 200 characters': 'Utilisez au plus 200 caractères',
  'Use at least 8 characters': 'Utilisez au moins 8 caractères',
  'This password is too easy to guess': 'Ce mot de passe est trop facile à deviner',
  'Do not use your login in your password': 'N’utilisez pas votre identifiant dans votre mot de passe',
  Required: 'Obligatoire',
  'Invalid input': 'Saisie invalide',
  'Expected number, received nan': 'Nombre attendu',
  'Invalid email': 'Adresse e-mail invalide',
  'Invalid date': 'Date invalide',
};
const ZOD_TYPE: Record<string, string> = {
  string: 'texte', number: 'nombre', integer: 'nombre entier', float: 'nombre décimal', boolean: 'booléen',
  object: 'objet', array: 'liste', null: 'vide', undefined: 'rien', nan: 'NaN', date: 'date',
};
const zt = (t: string) => ZOD_TYPE[t] ?? t;
const ZOD_RULES: Rule[] = [
  [/^Expected (\w+), received (\w+)$/, (a, b) => `Type attendu : ${zt(a)}, reçu : ${zt(b)}`],
  [/^String must contain at least (\d+) character\(s\)$/, (n) => `Doit contenir au moins ${n} caractère(s)`],
  [/^String must contain at most (\d+) character\(s\)$/, (n) => `Doit contenir au plus ${n} caractère(s)`],
  [/^String must contain exactly (\d+) character\(s\)$/, (n) => `Doit contenir exactement ${n} caractère(s)`],
  [/^Array must contain at most (\d+) element\(s\)$/, (n) => `Doit contenir au plus ${n} élément(s)`],
  [/^Array must contain at least (\d+) element\(s\)$/, (n) => `Doit contenir au moins ${n} élément(s)`],
  [/^Number must be greater than or equal to (\S+)$/, (n) => `Doit être supérieur ou égal à ${n}`],
  [/^Number must be greater than (\S+)$/, (n) => `Doit être supérieur à ${n}`],
  [/^Number must be less than or equal to (\S+)$/, (n) => `Doit être inférieur ou égal à ${n}`],
  [/^Number must be less than (\S+)$/, (n) => `Doit être inférieur à ${n}`],
  [/^Invalid enum value\. Expected (.+), received (.+)$/, (a, b) => `Valeur invalide. Attendu : ${a.replace(/ \| /g, ' ou ')}, reçu : ${b}`],
  [/^Invalid discriminator value\. Expected (.+)$/, (a) => `Type invalide. Attendu : ${a.replace(/ \| /g, ' ou ')}`],
];

/** Translates one zod issue message. */
export function localizeValidation(message: string, lang: Lang): string {
  if (lang === 'en') return message;
  return translate(message, ZOD_EXACT, ZOD_RULES) ?? message;
}

// ----------------------------------------------------------------------------- data shown by the UI

/** Offline-sync rejection reasons (station-offline.ts), as stored and returned to the terminal. */
const OFFLINE_REASON: Record<string, string> = {
  'invalid sale data': 'données de vente invalides',
  'unknown shift for this terminal': 'poste inconnu pour ce terminal',
  'unreadable approval code': 'code d’approbation illisible',
  'approval code does not match the sale': 'le code d’approbation ne correspond pas à la vente',
  'amount exceeds what the employee approved': 'le montant dépasse ce que l’employé a approuvé',
  'signature does not match a registered phone': 'la signature ne correspond à aucun téléphone enregistré',
  'phone key was revoked before the sale': 'la clé du téléphone a été révoquée avant la vente',
  'approval code already used': 'code d’approbation déjà utilisé',
  'wrong PIN': 'code PIN incorrect',
};

/** Driver restriction codes (restrictions.ts), in offline-sale review summaries. */
const RULE_FR: Record<string, string> = {
  plate_required: 'plaque manquante', grade_not_allowed: 'carburant non autorisé', station_not_allowed: 'station non autorisée',
  over_fill_cap: 'plafond par plein', over_daily_cap: 'plafond journalier', over_monthly_cap: 'plafond mensuel',
  offline_per_sale: 'plafond par vente', offline_driver_sales: 'nombre de ventes par chauffeur', offline_driver_total: 'plafond par chauffeur',
  offline_terminal_total: 'plafond du terminal', offline_pack_expired: 'pack hors ligne expiré',
};

/** Exception summaries generated by the server (stored in English). */
const SUMMARY_RULES: Rule[] = [
  [/^(.+): offline sale of (\S+ \S+) rejected at sync \((.+)\)$/,
    (st, amt, reason) => `${st} : vente hors ligne de ${amt} rejetée à la synchronisation (${OFFLINE_REASON[reason] ?? reason})`],
  [/^(.+): offline sale to (.+) not covered by (\S+ \S+)$/,
    (st, name, amt) => `${st} : vente hors ligne à ${name}, solde insuffisant de ${amt}`],
  [/^(.+) shift close: (.+) variance awaiting explanation$/,
    (st, parts) => `${st}, fermeture de poste : écart de ${parts} en attente d’explication`],
  [/^Dispute on (\S+ \S+) \((\S+) gal (\w+)\) at (.+) pump (\d+)$/,
    (amt, gal, g, st, pump) => `Contestation sur ${amt} (${gal} gal de ${gradeName(g)}) à ${st}, pompe ${pump}`],
  [/^(.+): offline sale to (.+) outside the driver's restrictions \((\w+)\)$/,
    (st, name, rule) => `${st} : vente hors ligne à ${name} en dehors des restrictions du chauffeur (${RULE_FR[rule] ?? rule})`],
  [/^(.+): offline sale to (.+) over the offline limits \((\w+)\)$/,
    (st, name, rule) => `${st} : vente hors ligne à ${name} au-delà des limites hors ligne (${RULE_FR[rule] ?? rule})`],
  [/^Return (\S+ \S+) from (.+) to company pool$/,
    (amt, name) => `Restitution de ${amt} de ${name} au solde non alloué de l’entreprise`],
];

/** Translates server-generated text that is returned as data (sync reasons, exception summaries). */
export function localizeData(text: string, lang: Lang): string {
  if (lang === 'en') return text;
  return frenchNumbers(translate(text, OFFLINE_REASON, SUMMARY_RULES) ?? text);
}

/**
 * `reason` is only server-generated on offline-sale records: sync results ({ clientId, status: 'rejected' })
 * and offline exception details ({ chargedMinor, pump }). Elsewhere (refunds, freezes…) a person typed it.
 */
const isOfflineRecord = (o: Record<string, any>) =>
  ('clientId' in o && o.status === 'rejected') || ('chargedMinor' in o && 'pump' in o);

/**
 * Returns a copy of a response payload with server-generated `summary` strings and offline-sale `reason`s
 * translated. Only known texts change (exact offline reasons and summary templates).
 */
export function localizePayload<T>(payload: T, lang: Lang): T {
  if (lang === 'en') return payload;
  const walk = (v: any, depth: number): any => {
    if (depth > 8 || v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    if (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) return v;
    const out: Record<string, any> = {};
    for (const [k, x] of Object.entries(v)) {
      const generated = k === 'summary' || (k === 'reason' && isOfflineRecord(v));
      out[k] = typeof x === 'string' && generated ? localizeData(x, lang) : walk(x, depth + 1);
    }
    return out;
  };
  return walk(payload, 0);
}
