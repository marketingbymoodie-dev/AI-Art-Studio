import { defineRailway, github, project, service } from "railway/iac";
// This repository manages only its own resources in the environment. Other
// repositories export their own partial name.
// See https://docs.railway.com/infrastructure-as-code#multi-repo-projects
export const partial = "AI-Art-Studio";
export default defineRailway((ctx) => {
  const production = ctx.environment === "production";
  const AIArtStudio = service("AI Art Studio", {
    source: github("marketingbymoodie-dev/AI-Art-Studio", {
      branch: production ? "production" : "staging",
      checkSuites: false,
    }),
    build: { buildEnvironment: "V3", builder: "RAILPACK" },
    healthcheck: "/api/ready",
    healthcheckTimeout: 300,
    replicas: { "us-west2": 1 },
    domains: production
      ? ["*.aiartstudio.app", "aiartstudio.app"]
      : ["*.staging.aiartstudio.app"],
    networking: { privateNetworkEndpoint: "appai-pod" },
  });

  return project("AI Art Studio", {
    variables: { managed: false },
    resources: [AIArtStudio],
  });
});
