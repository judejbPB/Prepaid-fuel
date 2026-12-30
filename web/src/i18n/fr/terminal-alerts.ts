// Terminal alerts (console and station manager): a terminal silent during an open shift, and back online.
export const fr: Record<string, string> = {
  '{station} is back online': '{station} est de nouveau en ligne',
  'Terminal {label} checked in again at {when}': 'Le terminal {label} s’est reconnecté le {when}',
  '{station}: terminal {label} has not checked in for {n} min': '{station} : le terminal {label} ne s’est pas connecté depuis {n} min',
  'last contact {when}': 'dernier contact le {when}',
  'shift of {name}': 'poste de {name}',
  'Usually the internet or power at the station: it can keep selling offline. Call the station; if it is really closed, tell the drivers.':
    'C’est généralement Internet ou le courant à la station : elle peut continuer à vendre hors ligne. Appelez la station ; si elle est vraiment fermée, prévenez les chauffeurs.',
  'Check the tablet’s internet connection and power. Sales made offline sync when it reconnects.':
    'Vérifiez la connexion Internet et l’alimentation de la tablette. Les ventes hors ligne se synchronisent à la reconnexion.',
  'Drivers told it is closed': 'Chauffeurs prévenus de la fermeture',
  'Tell drivers it is open again': 'Prévenir les chauffeurs de la réouverture',
  'Tell drivers it is closed': 'Prévenir les chauffeurs de la fermeture',
};
