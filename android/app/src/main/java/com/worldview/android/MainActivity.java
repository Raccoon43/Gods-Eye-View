package com.worldview.android;

import android.os.Bundle;
import android.view.WindowManager;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /**
     * Back closes what the page has open (dialog, then whatever takes Escape:
     * sheets, tools, viewers) before the app goes to the background. Returns
     * "true" when the page consumed it.
     */
    private static final String BACK_SCRIPT =
        "(function(){" +
        "var d=document.querySelector('dialog[open]');" +
        "if(d){if(d.requestClose)d.requestClose();else d.close();return true;}" +
        "var t=document.activeElement||document.body;" +
        "var e=new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true});" +
        "t.dispatchEvent(e);return e.defaultPrevented;})()";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(BrowserLoginPlugin.class);
        super.onCreate(savedInstanceState);
        // The globe draws 60 pictures a second at most. Under a finger, a 120 Hz
        // screen would have every one of them composed twice.
        WindowManager.LayoutParams window = getWindow().getAttributes();
        window.preferredRefreshRate = 60f;
        getWindow().setAttributes(window);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge() == null) {
                    moveTaskToBack(true);
                    return;
                }
                getBridge().getWebView().evaluateJavascript(BACK_SCRIPT, (result) -> {
                    if (!"true".equals(result)) moveTaskToBack(true);
                });
            }
        });
    }
}
