package com.matrixkeep.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.OutputStream;

@CapacitorPlugin(name = "PassportFiles")
public class PassportFilesPlugin extends Plugin {
    @PluginMethod
    public void save(PluginCall call) {
        String type = call.getString("type", "");
        String name = call.getString("name", "");
        String data = call.getString("data", "");
        if (!name.matches("MatrixKeep-passport\\.(pdf|doc|html)") ||
            !(type.equals("application/pdf") || type.equals("application/msword") || type.equals("text/html")) ||
            data.isEmpty() || data.length() > 32000000) {
            call.reject("Unsupported passport export.");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(type);
        intent.putExtra(Intent.EXTRA_TITLE, name);
        startActivityForResult(call, intent, "onDestination");
    }

    @ActivityCallback
    private void onDestination(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("Save cancelled.");
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null || !"content".equals(uri.getScheme())) {
            call.reject("Choose a document location.");
            return;
        }
        try (OutputStream file = getContext().getContentResolver().openOutputStream(uri, "wt")) {
            if (file == null) throw new java.io.IOException();
            file.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            call.resolve();
        } catch (Exception error) {
            call.reject("The passport could not be written to the selected location.");
        }
    }
}
