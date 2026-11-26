package app.mathlogs.android

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import app.mathlogs.android.ui.MathLogsApp
import app.mathlogs.android.ui.theme.MathLogsTheme

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { MathLogsTheme { MathLogsApp() } }
    }
}
