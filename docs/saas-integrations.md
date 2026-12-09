# SaaS integration settings

## Proposed experience

After signup, a customer adds a brand and its website. The account immediately has the public research, AI, and crawling capabilities GrowOS includes in its plan. The account administrator visits Integrations to connect private data or change a default. Account settings apply to every brand in that account. Website-to-property mappings stay specific to each website.

| Integration | GrowOS supplies | Account administrator controls |
| --- | --- | --- |
| SerpApi, DataForSEO | A vendor credential and default configurations for included services | Optional vendor credential, enabled services, search depth, location, and other supported settings |
| AI analyst and visibility sampling | An approved provider, model, and usage allowance | Optional provider key, choice of approved model, sampling settings within plan limits |
| Site crawler, PageSpeed, CrUX | Runtime, supported API credentials, crawl defaults | Crawl depth, page count, and collection frequency within platform limits |
| GA4 and Google Search Console | GrowOS Google OAuth application and callback | Authorize Google access, select properties, map websites, reconnect, or disconnect |
| Bing Webmaster | Connector and collection jobs | Supply a credential for the account's verified sites and map each website |
| RSS and custom endpoints | Fetching and scheduling | Feed URLs, endpoints, and any credentials required to read them |

Offer a vendor's paid data through the platform when the platform's vendor agreement covers that use. Otherwise expose the connector with account-supplied credentials.

## Two administration screens

**Platform → Integrations** is available to explicitly designated GrowOS operators. For each vendor, the operator configures credentials, included capabilities, default values, allowed overrides, plan limits, and availability. A user who owns a personal account or administers a customer account has no platform privileges.

**Account → Integrations** stays the account-level integrations page. Each catalog item remains visible with its effective source, health, and relevant action. Show **Included** with **Configure** for a managed service, **Connect Google** for an unconnected Google service, and **Using your key** when an account supplies credentials. Show configuration status separately from connection health so an inherited service is not labeled verified merely because the platform has a key.

| Account action | Effect |
| --- | --- |
| Configure | Edit permitted settings for all brands in the selected account |
| Use my key | Replace the credential for this vendor's compatible services in this account |
| Use platform default | Clear the override on that field or credential and resume inheritance |
| Turn off | Skip this capability for the account, including scheduled work |
| Disconnect | Revoke or remove an account grant and stop collection through it |
| Remove | Delete a customer-created instance, such as a custom endpoint |

## Resolution and storage

Keep the integration catalog in code. Each capability declares its credential group, access model, configurable fields and validation rules, and whether multiple instances are meaningful. SerpApi can use one credential group across search, extraction, and AI surfaces. DataForSEO's username and password form one credential bundle.

Store platform credentials in a server-side secret store. Store references and versioned platform defaults separately from account data. Store account credential overrides by account and credential group, and store only explicitly changed settings by account and capability. Existing account connections remain suitable for private grants and customer-created instances. Give each default instance a stable identity so overriding it replaces it in job enumeration. An explicitly added instance has its own identity.

Use one backend resolver for the Integrations page, connection tests, chat, and collection jobs. Given an authenticated account and capability, it checks platform availability, plan entitlement, and account enablement. For each permitted setting, use the account override if present, otherwise the platform value, otherwise the adapter default. Zero and false are explicit values. Validate the effective configuration against current plan and operational limits. Resolve the credential bundle independently. Private-data connectors always require that account's grant. A custom endpoint requires its own credential and can never receive a platform secret.

For example, GrowOS could supply a DataForSEO login and a default result limit of 50. An account could set its limit to 20 while continuing to use the platform login. Rotating that login would take effect for the account's next job. If the customer later supplies their own login, resetting the limit would leave their login in use. If their login fails, show **Needs attention** and pause affected calls until they fix it or explicitly restore platform credentials.

## Usage and rollout

Attribute each paid request to the account, brand where applicable, capability, and credential source. Enforce account-level allowances before dispatch. Reserve units atomically for concurrent jobs and reconcile actual usage after completion. Distinguish customer-paid provider usage from platform-paid usage while enforcing platform throughput limits for both.

Introduce the resolver and operator controls first. Preserve existing account credentials, private grants, website mappings, and saved settings. Treat existing managed-service configurations as account overrides and match them to default instances before enabling inheritance. Leave ambiguous or additional instances account-owned. Enable managed providers explicitly after credentials, limits, and health checks are in place. Never promote the initial account's private keys or Google grants automatically.
