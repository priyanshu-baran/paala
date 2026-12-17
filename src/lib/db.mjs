// DynamoDB access. Both tables use PROVISIONED capacity (5 RCU / 5 WCU each),
// which stays inside DynamoDB's always-free 25 RCU / 25 WCU.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand, UpdateCommand,
} from '@aws-sdk/lib-dynamodb';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
const FARMERS = process.env.FARMERS_TABLE;
const ALERTS = process.env.ALERTS_TABLE;

export async function getFarmer(chatId) {
  const out = await ddb.send(new GetCommand({ TableName: FARMERS, Key: { chatId } }));
  return out.Item;
}

export async function putFarmer(farmer) {
  await ddb.send(new PutCommand({
    TableName: FARMERS,
    Item: { ...farmer, updatedAt: new Date().toISOString() },
  }));
}

export async function scanFarmers() {
  const items = [];
  let ExclusiveStartKey;
  do {
    const out = await ddb.send(new ScanCommand({ TableName: FARMERS, ExclusiveStartKey }));
    items.push(...(out.Items ?? []));
    ExclusiveStartKey = out.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

// Writes the alert only if it doesn't exist yet. Returns false if it was already there,
// so a retried scheduled run never messages a farmer twice.
export async function putAlertOnce(alert) {
  try {
    await ddb.send(new PutCommand({
      TableName: ALERTS,
      Item: alert,
      ConditionExpression: 'attribute_not_exists(alertId)',
    }));
    return true;
  } catch (e) {
    if (e.name === 'ConditionalCheckFailedException') return false;
    throw e;
  }
}

export async function getAlert(chatId, alertId) {
  const out = await ddb.send(new GetCommand({ TableName: ALERTS, Key: { chatId, alertId } }));
  return out.Item;
}

export async function setAlertAck(chatId, alertId, ack) {
  await ddb.send(new UpdateCommand({
    TableName: ALERTS,
    Key: { chatId, alertId },
    UpdateExpression: 'SET ack = :a, ackAt = :t',
    ExpressionAttributeValues: { ':a': ack, ':t': new Date().toISOString() },
  }));
}
