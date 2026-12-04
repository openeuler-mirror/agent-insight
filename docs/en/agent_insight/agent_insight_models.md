# Registering a Model

Model registration is used to configure the large language model that evaluation tasks call. Viewing trace data that has already been reported does not require a registered model.

The platform ingestion API key is used for agent data reporting. The model API key in this chapter is issued by the model service provider. The two have different purposes.

## Prerequisites

- You have logged in to Agent Insight.
- You have obtained the Base URL, model name, and required authentication credentials of the model service.
- The Agent Insight server can access the model service.
- The self-built or gateway model provides an interface that is compatible with OpenAI Chat Completions.

## Adding a Model

1. In the left navigation pane, choose **Configuration > Model Registry**.
2. Click **New Model**. If no model is registered yet, you can also click **Register your first model**.
3. Search for and select a model provider. For self-built or gateway services, select LocalAI or Custom (OpenAI Compatible).
4. Enter the connection information.

   | Field | How to Fill In |
   | --- | --- |
   | **Config Name** | An easily identifiable name, for example, `evaluation-model`. |
   | **Provider** | Select the actual provider or Custom (OpenAI Compatible). |
   | **Base URL** | The model service address, subject to the actual interface of the provider. Retain prefixes such as `/v1` required by the service provider. You do not need to enter the trailing `/chat/completions` path. |
   | **Model Name** | The model identifier that the server actually provides. |
   | **API Key** | The credential provided by the model service provider. For Custom, you can leave it empty according to the service configuration. |
   | **Custom Headers** | For Custom, you can enter HTTP request headers required by the gateway, such as an authentication header or a tenant identifier. |

5. Click **Test Connection & Save**.
6. Wait for the page to display **Saved**, and then confirm the new configuration in the model list.

Before saving, the platform initiates a brief model request. The configuration is saved only after the connection test succeeds. If the test fails, adjust the configuration according to the error message and try again. Test calls may incur charges from the model service provider.

## Setting the Default Model

1. In the model list, find an available target model.
2. Click **Set default** for the model.
3. In the **Current Default** area on the right, check the name, Provider, Model, and Base URL.

The default model is used for related tasks that do not explicitly specify a model. The first user model becomes the default selection when no default configuration exists. The administrator may also have preset models, so after adding a model, check the actual display in **Current Default**.

## Verifying the Connection

1. In the **Health Check** area on the right, click **Re-check**.
2. Wait for the check to complete.
3. Confirm that the target model is displayed as available. If the check fails, troubleshoot as described in the following FAQs.

The connection check actually requests the model service. The status that the page initially displays cannot replace the result of this connection check.

## Updating or Deleting a Model

### Updating Connection Information

1. Click **Edit** on the target model card.
2. Modify the fields that need updates.
3. Click **Test Connection & Save**.
4. Return to the list and confirm that the new configuration is saved.

A saved key is displayed as a mask. If you keep the mask unchanged, the original key is used. To change the key, clear the input box first and then enter the new key. Administrator-preset models marked with **System Default** do not have edit or delete entries and are modified by the administrator in the server configuration.

### Deleting a Model

1. If the target model is the default model, first click **Set default** for another available model.
2. Click **Delete** on the model card to be deleted.
3. In the confirmation box, check the model name.
4. Click **Delete**.
5. Confirm that the configuration no longer exists in the model list.

## FAQs

| Symptom | Handling Method |
| --- | --- |
| The connection test fails. | Confirm that the platform server can access the Base URL, that the model name exists, and that the credentials are valid. |
| A self-built or gateway service cannot connect. | Confirm that the interface is compatible with OpenAI Chat Completions, and enter the custom request headers required by the gateway. |
| The configuration is saved, but a task still reports that no model is available. | Check **Current Default**, and confirm the selected model configuration in the related task. |
| The browser can access the model address, but the connection test fails. | The test is initiated by the Agent Insight server. Check the server network, the proxy, and the address that the server can see. |
| The API key is displayed only as dots or a mask. | This is the display after saving. Keep the original value to continue using it, and enter new credentials when you change it. |
