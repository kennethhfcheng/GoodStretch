package app.goodstretch

import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.DataInputStream
import java.io.File
import java.time.LocalDate

internal object FitNotesImporter {
    private const val MAX_BYTES = 50 * 1024 * 1024
    private class PreviewTooLarge : Exception()
    private val allowed = setOf("category", "exercise", "training_log", "comment",
        "measurement", "measurementrecord", "mrecord")
    private val header = "SQLite format 3\u0000".toByteArray(Charsets.US_ASCII)

    fun failure(message: String) = JSONObject().put("ok", false).put("summary", JSONObject())
        .put("exercises", JSONArray()).put("sets", JSONArray()).put("metrics", JSONArray())
        .put("warnings", JSONArray().put(message)).toString()

    @Synchronized
    fun read(context: Context, uri: Uri): String {
        val file = File(context.cacheDir, "fitnotes-import.db")
        try {
            SQLiteDatabase.deleteDatabase(file)
            val source = context.contentResolver.openInputStream(uri) ?: return failure("Cannot open backup")
            DataInputStream(source.buffered()).use { input ->
                val prefix = ByteArray(header.size)
                input.readFully(prefix)
                if (!prefix.contentEquals(header)) return failure("Expected a SQLite FitNotes backup")
                file.outputStream().buffered().use { out ->
                    out.write(prefix)
                    val buffer = ByteArray(32768)
                    var total = prefix.size
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        if (total > MAX_BYTES) return failure("Backup exceeds 50 MB")
                        out.write(buffer, 0, count)
                    }
                }
            }
            return SQLiteDatabase.openDatabase(file.path, null,
                SQLiteDatabase.OPEN_READONLY or SQLiteDatabase.NO_LOCALIZED_COLLATORS).use { parse(it) }
        } catch (_: PreviewTooLarge) {
            return failure("Too many records to preview safely. Import a smaller CSV export instead.")
        } catch (_: Exception) {
            return failure("Unreadable or unsupported FitNotes backup")
        } finally {
            SQLiteDatabase.deleteDatabase(file)
        }
    }

    private fun Cursor.text(vararg names: String): String {
        for (name in names) {
            val index = getColumnIndex(name)
            if (index >= 0 && !isNull(index) && getType(index) != Cursor.FIELD_TYPE_BLOB)
                return getString(index).trim().take(2000).dropLastWhile { it.isHighSurrogate() }
        }
        return ""
    }
    private fun Cursor.number(vararg names: String) =
        text(*names).toDoubleOrNull()?.takeIf { it.isFinite() && it >= 0 }
    private fun Cursor.day() = runCatching { LocalDate.parse(text("date").take(10)).toString() }.getOrNull()

    private fun parse(db: SQLiteDatabase): String {
        db.execSQL("PRAGMA trusted_schema = OFF")
        db.execSQL("PRAGMA query_only = ON")
        db.execSQL("PRAGMA cell_size_check = ON")
        val projection = setOf("_id", "id", "name", "category_id", "date", "exercise_id", "reps",
            "owner_type_id", "training_log_id", "owner_id", "log_id", "comment", "text", "notes",
            "duration_seconds", "seconds", "duration", "distance", "metric_distance", "metric_weight",
            "weight_kg", "imperial_weight", "weight", "weight_unit", "unit", "is_warmup", "warmup",
            "is_warm_up", "distance_unit", "distance_unit_name", "title", "unit_name", "measurement_id",
            "measure_id", "metric_value", "value")
        val tables = mutableSetOf<String>()
        db.rawQuery("SELECT name FROM sqlite_master WHERE type='table' AND rootpage>0", null).use { c ->
            while (c.moveToNext()) {
                val name = c.getString(0).lowercase()
                if (name in allowed) tables.add(name)
            }
        }
        val columns = tables.associateWith { table ->
            val names = mutableSetOf<String>()
            // Older system SQLite versions have table_info only (no generated columns).
            val pragma = if (android.os.Build.VERSION.SDK_INT >= 30) "table_xinfo" else "table_info"
            db.rawQuery("PRAGMA $pragma(\"$table\")", null).use { c ->
                while (c.moveToNext()) {
                    val name = c.text("name").lowercase()
                    if (name in projection && c.text("hidden") in setOf("", "0")) names.add(name)
                }
            }
            names
        }
        if ("name" !in columns["exercise"].orEmpty() ||
            !columns["training_log"].orEmpty().containsAll(listOf("exercise_id", "date")))
            return failure("Missing FitNotes exercise or training log fields")

        // A small file can expand substantially through joins and JSON encoding.
        var budget = 16 * 1024 * 1024
        fun rows(table: String, process: (Cursor) -> Unit) {
            if (table !in tables) return
            val fields = columns[table].orEmpty().joinToString(",") { "\"$it\"" }
            if (fields.isEmpty()) return
            db.rawQuery("SELECT $fields FROM \"$table\"", null).use { c ->
                while (c.moveToNext()) {
                    budget -= 64
                    if (budget < 0) throw PreviewTooLarge()
                    process(c)
                }
            }
        }
        val categories = mutableMapOf<String, String>()
        val exercises = linkedMapOf<String, JSONObject>()
        val notes = mutableMapOf<String, String>()
        val measures = mutableMapOf<String, Pair<String, String>>()
        val warnings = linkedSetOf<String>()
        val metrics = JSONArray()
        // Avoid keeping tens of thousands of Kotlin object graphs alive at once.
        val sets = StringBuilder()
        var count = 0
        var skipped = 0
        rows("category") { c ->
            val name = c.text("name").take(150)
            val id = c.text("_id","id")
            categories[id] = name
            budget -= name.length + id.length
        }
        rows("exercise") { c ->
            val id = c.text("_id","id")
            val name = c.text("name").take(200)
            if (id.isBlank() || name.isBlank()) return@rows
            val category = categories[c.text("category_id")].orEmpty()
            exercises[id] = JSONObject().put("id", id).put("name", name).put("exercise", name).put("category", category)
            budget -= id.length + name.length * 2 + category.length + 128
        }
        rows("comment") { c ->
            if (c.text("owner_type_id") !in listOf("", "1")) return@rows
            val id = c.text("training_log_id","owner_id","log_id")
            val note = c.text("comment","text","notes")
            if (id.isNotEmpty()) notes[id] = note
            budget -= note.length + id.length
        }
        rows("training_log") { c ->
            val ex = exercises[c.text("exercise_id")]
            val day = c.day()
            val id = c.text("_id","id").ifEmpty { (count + skipped + 1).toString() }
            val reps = c.number("reps") ?: 0.0
            val seconds = c.number("duration_seconds","seconds","duration") ?: 0.0
            val distance = c.number("distance","metric_distance") ?: 0.0
            if (ex == null || day == null || reps % 1 != 0.0 || (reps == 0.0 && seconds == 0.0 && distance == 0.0)) {
                skipped++
                return@rows
            }
            val weight = c.number("metric_weight","weight_kg")
                ?: c.number("imperial_weight")?.times(0.45359237)
                ?: c.number("weight")?.let { raw ->
                    if (c.text("weight_unit","unit").startsWith("lb", true)) raw * 0.45359237 else raw
                }
            val comment = notes[id] ?: c.text("comment","notes")
            val warmup = c.text("is_warmup","warmup","is_warm_up") in listOf("1","true") ||
                comment.startsWith("[Warmup]", true)
            val unit = when (c.text("distance_unit","distance_unit_name").trim().lowercase()) {
                "m", "metre", "metres", "meter", "meters" -> "m"
                "km", "kilometre", "kilometres", "kilometer", "kilometers" -> "km"
                "mi", "mile", "miles" -> "mi"
                "yd", "yard", "yards" -> "yd"
                else -> ""
            }
            if (distance > 0 && unit.isEmpty())
                warnings.add("Some cardio distances have missing or unknown units. Set a unit to calculate pace.")
            val row = JSONObject().put("id", "fit:db:$id").put("date", day).put("ts", day+"T00:00:00")
                .put("order", count).put("exercise", ex.getString("name")).put("category", ex.getString("category"))
                .put("weightKg", weight ?: JSONObject.NULL).put("reps", reps.takeIf { it > 0 } ?: JSONObject.NULL)
                .put("seconds", seconds).put("distance", distance.takeIf { it > 0 } ?: JSONObject.NULL)
                .put("distanceUnit", if (distance > 0) unit else "").put("notes", comment)
                .put("warmup", warmup).toString()
            budget -= row.length
            if (budget < 0) throw PreviewTooLarge()
            if (count++ > 0) sets.append(',')
            sets.append(row)
        }
        rows("measurement") { c ->
            val name = c.text("name","title").lowercase()
            val unit = c.text("unit","unit_name").lowercase()
            val id = c.text("_id","id")
            measures[id] = name to unit
            budget -= name.length + unit.length + id.length
        }
        val records = listOf("measurementrecord","mrecord","measurement").firstOrNull {
            "date" in columns[it].orEmpty()
        }
        if (records != null) rows(records) { c ->
            val definition = measures[c.text("measurement_id","measure_id")]
            val name = (definition?.first ?: c.text("name","title").lowercase()).replace(" ", "")
            val day = c.day() ?: return@rows
            val raw = c.number("metric_value","value") ?: return@rows
            val weight = name in listOf("weight","bodyweight")
            if (!weight && name !in listOf("bodyfat","bodyfat%","bodyfatpercentage")) {
                warnings.add("Only body weight and body fat measurements are supported.")
                return@rows
            }
            val unit = c.text("unit").ifEmpty { definition?.second.orEmpty() }.lowercase()
            val value = if (weight && unit.startsWith("lb") && c.number("metric_value") == null)
                raw * 0.45359237 else raw
            if ((weight && value <= 0) || (!weight && value > 100)) return@rows
            val ref = if (weight) "bodyweight" else "bodyfat"
            val label = if (weight) "kg" else "%"
            metrics.put(JSONObject().put("date", day).put("ref", ref).put("value", value).put("unit", label))
            budget -= 256
        }
        if (skipped > 0) warnings.add("Skipped $skipped incomplete or invalid sets.")
        val summary = JSONObject().put("exercises", exercises.size).put("sets", count)
            .put("metrics", metrics.length()).put("skipped", skipped)
        val result = JSONObject().put("ok", true).put("summary", summary)
            .put("exercises", JSONArray(exercises.values)).put("metrics", metrics)
            .put("warnings", JSONArray(warnings))
        return result.toString().dropLast(1) + ",\"sets\":[$sets]}"
    }
}
