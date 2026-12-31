// Личные настройки для ib_helper.html. Положи этот файл в ту же папку. Никуда не выкладывай.
window.IB_HELPER_SETTINGS = {
  "format": "ib-helper-settings",
  "version": 1,
  "rules": [
    {
      "name": "Акции",
      "share": 80,
      "parts": [
        {
          "name": "Весь мир",
          "share": 75,
          "tickers": [
            "TICKER1"
          ]
        },
        {
          "name": "Малые компании",
          "share": 25,
          "tickers": [
            "TICKER2",
            "TICKER3"
          ]
        }
      ]
    },
    {
      "name": "Облигации",
      "share": 20,
      "tickers": [
        "TICKER4"
      ]
    }
  ],
  "cashPercent": 0,
  "excluded": [
    "TICKER5"
  ],
  "rebalance": {
    "mode": "rules",
    "buyOnly": true,
    "fractional": false,
    "minTrade": ""
  },
  "classes": {
    "TICKER1": "equity",
    "TICKER2": "equity",
    "TICKER3": "stock",
    "TICKER4": "fund"
  }
};
