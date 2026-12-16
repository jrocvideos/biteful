package com.biteful.app;

import android.net.Uri;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Product flavors share the native shell but never share an installation identity.
        // The KDS starts at restaurant selection; the driver flavor retains the default entry.
        if (savedInstanceState == null && !BuildConfig.LAUNCH_PATH.isEmpty()) {
            String currentUrl = getBridge().getWebView().getUrl();
            if (currentUrl != null) {
                Uri launchUri = Uri.parse(currentUrl).buildUpon()
                    .path(BuildConfig.LAUNCH_PATH)
                    .clearQuery()
                    .fragment(null)
                    .build();
                getBridge().getWebView().loadUrl(launchUri.toString());
            }
        }
    }
}
