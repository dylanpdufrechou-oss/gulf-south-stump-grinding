/**
 * $0 Google Sheets + Drive webhook for website leads.
 * Paste into Extensions → Apps Script on the leads spreadsheet, set the
 * script property WEBHOOK_SECRET, deploy as a web app (execute as you, anyone),
 * then put that URL in GOOGLE_SHEETS_WEBHOOK_URL.
 *
 * Actions: ping, find, save, update, count. Photos are saved in Drive.
 */
function doPost(e) {
  var body = JSON.parse(e.postData.contents);
  var expected = PropertiesService.getScriptProperties().getProperty("WEBHOOK_SECRET");
  if (expected && body.token !== expected) return json_({ ok: false });

  if (body.action === "ping") return json_({ ok: true });
  if (body.action === "find") return json_({ ok: true, lead: findLead_(body.idempotencyKey, body.since) });
  if (body.action === "save") {
    saveLead_(body.lead);
    return json_({ ok: true });
  }
  if (body.action === "update") {
    updateLead_(body);
    return json_({ ok: true });
  }
  if (body.action === "count") return json_({ ok: true, count: countLeads_(body) });
  return json_({ ok: false });
}

function sheet_() {
  var ss = SpreadsheetApp.getActive();
  var sheet = ss.getSheetByName("Leads") || ss.insertSheet("Leads");
  if (sheet.getLastRow() === 0) {
    sheet.appendRow([
      "leadId", "createdAt", "name", "phone", "phoneNormalized", "email", "city", "serviceType",
      "details", "idempotencyKey", "notificationStatus", "notificationAttempts", "notificationError",
      "escalatedAt", "jobberSyncStatus", "jobberRequestId", "photoCount", "photoLinks", "ipHash",
    ]);
  }
  return sheet;
}

function findLead_(key, since) {
  var values = sheet_().getDataRange().getValues();
  for (var i = values.length - 1; i >= 1; i--) {
    if (values[i][9] === key && String(values[i][1]) >= since) return rowToLead_(values[i]);
  }
  return null;
}

function saveLead_(lead) {
  var links = [];
  var photos = lead.photos || [];
  for (var i = 0; i < photos.length; i++) {
    var bytes = Utilities.base64Decode(photos[i].dataBase64);
    var file = DriveApp.createFile(Utilities.newBlob(bytes, photos[i].contentType, lead.leadId + "-" + photos[i].filename));
    links.push(file.getUrl());
  }
  sheet_().appendRow([
    lead.leadId, lead.createdAt, lead.name, lead.phone, lead.phoneNormalized, lead.email || "",
    lead.city, lead.serviceType, lead.details || "", lead.idempotencyKey, lead.notificationStatus,
    lead.notificationAttempts || 0, lead.notificationError || "", lead.escalatedAt || "",
    lead.jobberSyncStatus || "skipped", lead.jobberRequestId || "", photos.length, links.join(" "), lead.ipHash || "",
  ]);
}

function updateLead_(body) {
  var sheet = sheet_();
  var values = sheet.getDataRange().getValues();
  for (var i = 1; i < values.length; i++) {
    if (values[i][0] !== body.leadId) continue;
    if (body.notificationStatus) sheet.getRange(i + 1, 11).setValue(body.notificationStatus);
    if (body.notificationAttempts != null) sheet.getRange(i + 1, 12).setValue(body.notificationAttempts);
    if (body.notificationError != null) sheet.getRange(i + 1, 13).setValue(body.notificationError);
    if (body.escalatedAt != null) sheet.getRange(i + 1, 14).setValue(body.escalatedAt);
    if (body.jobberSyncStatus) sheet.getRange(i + 1, 15).setValue(body.jobberSyncStatus);
    if (body.jobberRequestId != null) sheet.getRange(i + 1, 16).setValue(body.jobberRequestId);
    return;
  }
}

function countLeads_(body) {
  var column = body.field === "phoneNormalized" ? 4 : 18;
  var values = sheet_().getDataRange().getValues();
  var count = 0;
  for (var i = 1; i < values.length; i++) {
    if (values[i][column] === body.value && String(values[i][1]) >= body.since) count++;
  }
  return count;
}

function rowToLead_(row) {
  return {
    leadId: row[0],
    createdAt: row[1],
    name: row[2],
    phone: row[3],
    phoneNormalized: row[4],
    email: row[5],
    city: row[6],
    serviceType: row[7],
    details: row[8],
    idempotencyKey: row[9],
    notificationStatus: row[10],
    notificationAttempts: row[11],
    photoCount: row[16],
    ipHash: row[18],
  };
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
