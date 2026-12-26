const config = {
  MINAFEE: "200000000",
  // Public, not a secret: it only identifies this client. Users are authenticated by their JWT.
  ZKCLOUDWORKER_AUTH:
    "M6t4jtbBAFFXhLERHQWyEB9JA9xi4cWqmYduaCXtbrFjb7yaY7TyaXDunKDJNiUTBEcyUomNXJgC",
  ZKCLOUDWORKER_API: "https://api.zkcloudworker.com/v1/",
  ZKCLOUDWORKER_NATS: "https://cloud.zkcloudworker.com:4222",
  ZKCLOUDWORKER_NATS_WS: "wss://cloud.zkcloudworker.com:4223",
};

export { config };
