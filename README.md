# पाला · Paala

**Field-level frost warnings for farmers, in Hindi.**

Every winter, one frosty night can blacken a potato or mustard field. The fix is free (light irrigation the evening before), but farmers rarely know *which* evening. Paala checks the night forecast for each farmer's own field and, at 4 PM, tells them in Hindi whether frost is coming and the one thing to do before sunset.

> Built for WeMakeDevs × AWS **Winter Hacks** (Bharat Builds Tour), Dec 2026. Work in progress.

## How it works

1. A farmer opens the Telegram bot, shares the field's location (or types the village name) and picks the crop.
2. Every day at 4 PM IST, AWS EventBridge Scheduler runs a Lambda that fetches the hourly forecast for 10 PM–8 AM at each field from Open-Meteo and applies the frost rule.
3. If the risk is high, the farmer gets a Hindi alert with the action to take and two buttons: "✅ irrigated" / "❌ couldn't".
4. At 9 PM a fresh forecast is checked: reminders go to farmers still at high risk who haven't responded.

### Frost rule (v2)
Hours from 10 PM to 8 AM are checked one by one. A *clear, calm* hour has cloud cover ≤ 30% and wind ≤ 8 km/h.
- **High:** any hour ≤ 1°C, or ≥ 2 consecutive clear, calm hours ≤ 3°C, or a Medium night with dew point ≤ 0°C (dry air → black frost).
- **Medium:** any clear, calm hour ≤ 5°C.
- **Low:** no message.

Advice comes only from a fixed table based on IMD's cold-wave advisory. The software never invents farming advice.

## AWS architecture (always-free tier)

| Part | Service |
|---|---|
| Telegram webhook | AWS Lambda + Function URL |
| 4 PM / 9 PM checks | Amazon EventBridge Scheduler (Asia/Kolkata) |
| Farmers, alerts | Amazon DynamoDB (provisioned capacity) |
| Bot secrets | AWS Systems Manager Parameter Store |
| Logs | Amazon CloudWatch Logs (7-day retention) |
| Infrastructure as code | AWS SAM |

## Run the tests
```
npm test
```

## Deploy
```
sam deploy
```
Requires SSM parameters `/paala/telegram-token` and `/paala/webhook-secret` (SecureString).

## Credits
- Weather data: [Open-Meteo](https://open-meteo.com) (CC BY 4.0)
- Frost advice: India Meteorological Department cold-wave advisory
- AI tools used while building: Claude (Anthropic)
