import { SaveAlertsRequest, type AlertsDto } from "@clawdesk/shared";
import type { FastifyInstance } from "fastify";
import type { AlertService } from "../alerts/alert-service.js";
import type { Db } from "../db/client.js";
import { getSetting, putSetting } from "../db/settings.js";

export const ALERTS_SETTING = "alerts.enabled";
/** On until the owner switches it off. */
export const alertsEnabled = (db: Db): boolean => getSetting<boolean>(db, ALERTS_SETTING) !== false;

export function registerAlertRoutes(app: FastifyInstance, deps: { alerts?: AlertService; db: Db }): void {
  const state = (): AlertsDto => ({ enabled: alertsEnabled(deps.db), recent: deps.alerts?.recent() ?? [] });
  app.get("/api/system/alerts", async (): Promise<AlertsDto> => state());
  app.post("/api/system/alerts", async (request): Promise<AlertsDto> => {
    putSetting(deps.db, ALERTS_SETTING, SaveAlertsRequest.parse(request.body).enabled);
    return state();
  });
}
