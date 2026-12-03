import os
import unittest
from unittest.mock import patch

from opentelemetry import trace

import agent_insight_autogen as sdk


class AutoGenTransportTest(unittest.TestCase):
    def test_explicit_project_endpoint_uses_bearer_and_legacy_keeps_header(self):
        modern = "https://example.test/v1/projects/scope-v1/observation/otlp/v1/traces"
        legacy = "https://example.test/api/ingest/otel/v1/traces"
        for endpoint, headers in (
            (modern, {"Authorization": "Bearer fixture"}),
            (legacy, {"x-witty-api-key": "fixture"}),
        ):
            with (
                self.subTest(endpoint=endpoint),
                patch.object(trace, "get_tracer_provider", return_value=trace.ProxyTracerProvider()),
                patch.object(trace, "set_tracer_provider"),
                patch.object(sdk, "AutoGenBatchSpanProcessor"),
                patch("opentelemetry.exporter.otlp.proto.http.trace_exporter.OTLPSpanExporter") as exporter,
            ):
                sdk.configure(endpoint, "fixture")
                exporter.assert_called_once_with(endpoint=endpoint, headers=headers)

    def test_explicit_project_address_takes_priority_over_existing_legacy_base(self):
        legacy = {"AGENT_INSIGHT_URL": "https://example.test/", "AGENT_INSIGHT_API_KEY": "fixture"}
        project = "https://example.test/v1/projects/default/observation/otlp/v1/traces"
        with patch.dict(os.environ, legacy, clear=True):
            self.assertEqual(sdk._settings(None), ("https://example.test/api/ingest/otel/v1/traces", "fixture"))
        with patch.dict(os.environ, {**legacy, "AGENT_INSIGHT_TRACE_ENDPOINT": project}, clear=True):
            self.assertEqual(sdk._settings(None), (project, "fixture"))
