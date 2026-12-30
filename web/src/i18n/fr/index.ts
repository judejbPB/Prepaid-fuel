import { fr as accounting } from './accounting';
import { fr as alerts } from './alerts';
import { fr as assistant } from './assistant';
import { fr as audit } from './audit';
import { fr as reports } from './reports';
import { fr as common } from './common';
import { fr as corporate } from './corporate';
import { fr as distributor } from './distributor';
import { fr as employee } from './employee';
import { fr as station } from './station';
import { fr as usage } from './usage';
import { fr as stationPerf } from './station-perf';
import { fr as stationMap } from './station-map';
import { fr as twoStep } from './two-step';
import { fr as staff } from './staff';
import { fr as restrictions } from './restrictions';
import { fr as settlement } from './settlement';
import { fr as monitoring } from './monitoring';
import { fr as offlineLimits } from './offline-limits';
import { fr as driverApp } from './driver-app';
import { fr as pilot } from './pilot';
import { fr as pilotReview } from './pilot-review';
import { fr as fuelAllocation } from './fuel-allocation';
import { fr as prices } from './prices';
import { fr as corrections } from './corrections';
import { fr as notifications } from './notifications';

// Shared words (common) win over a screen's own choice, so a term reads the same everywhere.
export const FR: Record<string, string> = { ...accounting, ...alerts, ...assistant, ...reports, ...usage, ...stationPerf, ...stationMap, ...twoStep, ...staff, ...restrictions, ...settlement, ...monitoring, ...offlineLimits, ...driverApp, ...pilot, ...pilotReview, ...fuelAllocation, ...prices, ...corrections, ...notifications, ...audit, ...distributor, ...corporate, ...station, ...employee, ...common };
