import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, parseApiErrorMessage, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import AdminLayout from "@/components/admin-layout";

type MetaPixelSettings = {
  enabled: boolean;
  pixelId: string;
  tokenConfigured: boolean;
  tokenLastFour: string;
  configuredAt: string | null;
  encryptionConfigured: boolean;
};

type MetaPixelTestResult = {
  ok: boolean;
  error?: string;
  errorCode?: number | string;
  eventsReceived?: number;
  messages?: unknown;
  fbtraceId?: string;
  eventName?: string;
  eventId?: string;
  eventTime?: number;
  sentAt?: string;
  pixelId?: string;
  testEventCodeSent?: boolean;
};

function tokenStatus(data: MetaPixelSettings | undefined): string {
  if (!data?.tokenConfigured) return "No token saved yet.";
  const when = data.configuredAt ? new Date(data.configuredAt).toLocaleString() : "";
  const tail = data.tokenLastFour ? `••••${data.tokenLastFour}` : "Token configured";
  return when ? `${tail} · saved ${when}` : tail;
}

function formatMetaMessages(messages: unknown): string {
  if (messages == null) return "none";
  if (Array.isArray(messages) && messages.length === 0) return "none";
  if (typeof messages === "string") return messages || "none";
  try {
    return JSON.stringify(messages);
  } catch {
    return String(messages);
  }
}

function formatSentAt(result: MetaPixelTestResult): string {
  if (result.sentAt) {
    const date = new Date(result.sentAt);
    if (!Number.isNaN(date.getTime())) {
      return `${date.toLocaleString()} (event_time ${result.eventTime ?? "—"})`;
    }
  }
  if (typeof result.eventTime === "number") {
    return `${new Date(result.eventTime * 1000).toLocaleString()} (event_time ${result.eventTime})`;
  }
  return "—";
}

export default function MetaPixelSettingsPage() {
  const { toast } = useToast();
  const { data, isLoading, isError } = useQuery<MetaPixelSettings>({
    queryKey: ["/api/admin/meta-pixel"],
  });
  const [enabled, setEnabled] = useState(false);
  const [pixelId, setPixelId] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [testEventCode, setTestEventCode] = useState("");
  const [testResult, setTestResult] = useState<MetaPixelTestResult | null>(null);
  const [testError, setTestError] = useState("");

  useEffect(() => {
    if (!data) return;
    setEnabled(!!data.enabled);
    setPixelId(data.pixelId || "");
    setAccessToken("");
  }, [data]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("PUT", "/api/admin/meta-pixel", {
        enabled,
        pixelId,
        accessToken: accessToken.trim() || undefined,
      });
      return res.json() as Promise<MetaPixelSettings>;
    },
    onSuccess: () => {
      setAccessToken("");
      setTestResult(null);
      setTestError("");
      toast({ title: "Saved", description: "Meta Pixel settings updated for this shop." });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/meta-pixel"] });
    },
    onError: (err: Error) => {
      toast({ title: "Could not save", description: err.message, variant: "destructive" });
    },
  });

  const testMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/meta-pixel/test-event", {
        testEventCode: testEventCode.trim() || undefined,
      });
      return res.json() as Promise<MetaPixelTestResult>;
    },
    onSuccess: (result) => {
      setTestError("");
      setTestResult(result);
    },
    onError: (err: Error) => {
      setTestResult(null);
      setTestError(parseApiErrorMessage(err) || "Test event failed.");
    },
  });

  if (isError) {
    return (
      <AdminLayout>
        <div className="p-6">
          <p className="text-muted-foreground">Meta Pixel settings are not available for this store.</p>
        </div>
      </AdminLayout>
    );
  }

  return (
    <AdminLayout>
      <div className="max-w-3xl mx-auto p-6 space-y-6">
        <div>
          <h1 className="text-2xl font-semibold">Meta Pixel</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Settings → Integrations → Meta Pixel. Server-side MyPetGenerated events stay off until this shop saves a pixel ID and access token.
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Conversions API</CardTitle>
            <CardDescription>
              The browser pixel still fires from the Facebook & Instagram sales channel. This page only controls the server-side mirror.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {isLoading ? (
              <Skeleton className="h-40 w-full" />
            ) : (
              <>
                {!data?.encryptionConfigured && (
                  <p className="text-sm text-destructive">
                    APP_ENCRYPTION_KEY is not set on this server, so a new access token cannot be saved.
                  </p>
                )}
                <label className="flex items-start gap-3">
                  <Checkbox
                    checked={enabled}
                    onCheckedChange={(value) => setEnabled(value === true)}
                    data-testid="checkbox-meta-pixel-enabled"
                  />
                  <span>
                    <span className="font-medium">Enable Meta Pixel server-side events</span>
                    <span className="block text-sm text-muted-foreground mt-1">
                      Mirror MyPetGenerated events to your Meta Pixel via the Conversions API. Improves coverage on iOS and for ad-blocker users.
                    </span>
                  </span>
                </label>
                <div className="space-y-2">
                  <Label htmlFor="meta-pixel-id">Meta Pixel ID</Label>
                  <Input
                    id="meta-pixel-id"
                    value={pixelId}
                    onChange={(e) => setPixelId(e.target.value)}
                    inputMode="numeric"
                    autoComplete="off"
                    data-testid="input-meta-pixel-id"
                  />
                  <p className="text-sm text-muted-foreground">
                    The numeric pixel ID from Meta Events Manager → your pixel header.
                  </p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="meta-pixel-token">CAPI Access Token</Label>
                  <Input
                    id="meta-pixel-token"
                    type="password"
                    value={accessToken}
                    onChange={(e) => setAccessToken(e.target.value)}
                    autoComplete="new-password"
                    placeholder={data?.tokenConfigured ? "Enter a new token to replace the saved one" : ""}
                    data-testid="input-meta-pixel-token"
                  />
                  <p className="text-sm text-muted-foreground">
                    Generate in Meta Events Manager → your pixel → Settings → Generate access token.
                  </p>
                  <p className="text-sm" data-testid="text-meta-pixel-token-status">{tokenStatus(data)}</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="meta-pixel-test-event-code">Test event code</Label>
                  <Input
                    id="meta-pixel-test-event-code"
                    value={testEventCode}
                    onChange={(e) => setTestEventCode(e.target.value)}
                    autoComplete="off"
                    placeholder="TEST12345"
                    data-testid="input-meta-pixel-test-event-code"
                  />
                  <p className="text-sm text-muted-foreground">
                    Optional. Copy the code from Meta Events Manager → Test events. It is sent only with this test event.
                  </p>
                </div>
                <div className="flex flex-wrap gap-3">
                  <Button
                    onClick={() => saveMutation.mutate()}
                    disabled={saveMutation.isPending}
                    data-testid="button-save-meta-pixel"
                  >
                    Save
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => testMutation.mutate()}
                    disabled={testMutation.isPending || !data?.tokenConfigured}
                    data-testid="button-test-meta-pixel"
                  >
                    Send test event
                  </Button>
                </div>
                {testError && (
                  <p className="text-sm text-destructive" data-testid="text-meta-pixel-test-result">{testError}</p>
                )}
                {testResult && (
                  <div className="rounded-md border p-3 text-sm space-y-1" data-testid="text-meta-pixel-test-result">
                    <p className={testResult.ok ? "" : "text-destructive"}>
                      {testResult.ok
                        ? `Test event sent${typeof testResult.eventsReceived === "number" ? ` (${testResult.eventsReceived} received)` : ""}.`
                        : (testResult.error || "Test event failed.")}
                    </p>
                    {!testResult.ok && testResult.errorCode != null && (
                      <p>Meta error code: {String(testResult.errorCode)}</p>
                    )}
                    <p>Event name: {testResult.eventName || "—"}</p>
                    <p>Event ID: {testResult.eventId || "—"}</p>
                    <p>Time sent: {formatSentAt(testResult)}</p>
                    <p>Pixel ID: {testResult.pixelId || "—"}</p>
                    <p>Test event code sent: {testResult.testEventCodeSent ? "yes" : "no"}</p>
                    <p>events_received: {typeof testResult.eventsReceived === "number" ? testResult.eventsReceived : "—"}</p>
                    <p>messages: {formatMetaMessages(testResult.messages)}</p>
                    <p>fbtrace_id: {testResult.fbtraceId || "—"}</p>
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </AdminLayout>
  );
}
