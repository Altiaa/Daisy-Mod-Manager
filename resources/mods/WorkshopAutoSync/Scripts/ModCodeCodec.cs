using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace WorkshopAutoSync
{
    public struct ParsedModCode
    {
        public List<ulong> WorkshopIds;
        public string JoinString;
    }

    public struct RejoinRecord
    {
        public ulong LobbyId;
        public string JoinString;
        public DateTime UtcTimestamp;
    }

    public static class ModCodeCodec
    {
        public const string CODE_PREFIX = "CKMODS1:";
        public const string JOIN_MARKER = "|J:";
        private const string REJOIN_V2_PREFIX = "V2";
        private const string BASE36_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
        private const ulong BASE36 = 36UL;

        public static string EncodeModCode(IEnumerable<ulong> workshopIds, string joinString = null)
        {
            List<ulong> sorted = NormalizeIds(workshopIds);
            StringBuilder sb = new StringBuilder();
            sb.Append(CODE_PREFIX);

            for (int i = 0; i < sorted.Count; i++)
            {
                if (i > 0)
                {
                    sb.Append('.');
                }
                sb.Append(ToBase36(sorted[i]));
            }

            if (!string.IsNullOrEmpty(joinString))
            {
                string trimmedJoin = joinString.Trim();
                if (trimmedJoin.Length > 0)
                {
                    sb.Append(JOIN_MARKER);
                    sb.Append(trimmedJoin);
                }
            }

            return sb.ToString();
        }

        public static bool TryDecodeModCode(string input, out ParsedModCode result, out string error)
        {
            result = new ParsedModCode();
            result.WorkshopIds = new List<ulong>();
            result.JoinString = null;
            error = null;

            if (string.IsNullOrEmpty(input))
            {
                error = "Mod code is empty.";
                return false;
            }

            string cleaned = SanitizePaste(input);
            if (cleaned.Length == 0)
            {
                error = "Mod code is empty.";
                return false;
            }

            if (!cleaned.StartsWith(CODE_PREFIX, StringComparison.OrdinalIgnoreCase))
            {
                error = "Invalid mod code prefix (expected CKMODS1:).";
                return false;
            }

            string body = cleaned.Substring(CODE_PREFIX.Length);
            string idsPart = body;
            string joinPart = null;

            int joinIndex = body.IndexOf(JOIN_MARKER, StringComparison.OrdinalIgnoreCase);
            if (joinIndex >= 0)
            {
                idsPart = body.Substring(0, joinIndex);
                string rawJoin = body.Substring(joinIndex + JOIN_MARKER.Length).Trim();
                if (rawJoin.Length > 0)
                {
                    joinPart = rawJoin;
                }
            }

            if (string.IsNullOrEmpty(idsPart))
            {
                error = "Mod code does not contain any Workshop mod IDs.";
                return false;
            }

            string[] tokens = idsPart.Split('.');
            HashSet<ulong> seen = new HashSet<ulong>();
            List<ulong> ids = new List<ulong>();

            for (int i = 0; i < tokens.Length; i++)
            {
                string token = tokens[i].Trim();
                if (token.Length == 0)
                {
                    error = "Mod code contains an empty mod ID token.";
                    return false;
                }

                ulong id;
                if (!TryFromBase36(token, out id) || id == 0UL)
                {
                    error = string.Format("Invalid mod ID token '{0}'.", token);
                    return false;
                }

                if (seen.Add(id))
                {
                    ids.Add(id);
                }
            }

            if (ids.Count == 0)
            {
                error = "Mod code does not contain any valid Workshop mod IDs.";
                return false;
            }

            ids.Sort();
            result.WorkshopIds = ids;
            result.JoinString = joinPart;
            return true;
        }

        public static string FormatLobbyPayload(IEnumerable<ulong> workshopIds)
        {
            List<ulong> sorted = NormalizeIds(workshopIds);
            if (sorted.Count == 0)
            {
                return string.Empty;
            }

            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < sorted.Count; i++)
            {
                if (i > 0)
                {
                    sb.Append(',');
                }
                sb.Append(sorted[i].ToString(CultureInfo.InvariantCulture));
            }
            return sb.ToString();
        }

        public static List<ulong> ParseLobbyPayload(string raw)
        {
            List<ulong> ids = new List<ulong>();
            if (string.IsNullOrEmpty(raw))
            {
                return ids;
            }

            HashSet<ulong> seen = new HashSet<ulong>();
            string[] parts = raw.Split(new char[] { ',' }, StringSplitOptions.RemoveEmptyEntries);
            for (int i = 0; i < parts.Length; i++)
            {
                string token = parts[i].Trim();
                ulong id;
                if (ulong.TryParse(token, NumberStyles.None, CultureInfo.InvariantCulture, out id) && id != 0UL)
                {
                    if (seen.Add(id))
                    {
                        ids.Add(id);
                    }
                }
            }

            ids.Sort();
            return ids;
        }

        public static string FormatRejoinFile(ulong lobbyId, string joinString, DateTime utcNow)
        {
            string safeJoin = joinString == null ? string.Empty : joinString.Trim();
            DateTime utc = utcNow.Kind == DateTimeKind.Utc ? utcNow : utcNow.ToUniversalTime();
            return string.Format(
                CultureInfo.InvariantCulture,
                "{0}|{1}|{2}|{3}",
                REJOIN_V2_PREFIX,
                lobbyId,
                utc.Ticks,
                safeJoin);
        }

        public static bool TryParseRejoinFile(string content, DateTime utcNow, TimeSpan maxAge, out RejoinRecord record)
        {
            record = new RejoinRecord();
            if (string.IsNullOrEmpty(content))
            {
                return false;
            }

            string trimmed = content.Trim();
            string[] parts = trimmed.Split('|');
            ulong lobbyId = 0UL;
            long ticks = 0L;
            string joinString = string.Empty;

            if (parts.Length >= 4 && string.Equals(parts[0], REJOIN_V2_PREFIX, StringComparison.Ordinal))
            {
                if (!ulong.TryParse(parts[1].Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out lobbyId))
                {
                    return false;
                }
                if (!long.TryParse(parts[2].Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out ticks))
                {
                    return false;
                }
                if (parts.Length == 4)
                {
                    joinString = parts[3].Trim();
                }
                else
                {
                    joinString = string.Join("|", parts, 3, parts.Length - 3).Trim();
                }
            }
            else if (parts.Length == 2)
            {
                // Legacy format: <lobbyId>|<utcTicks>
                if (!ulong.TryParse(parts[0].Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out lobbyId))
                {
                    return false;
                }
                if (!long.TryParse(parts[1].Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out ticks))
                {
                    return false;
                }
                joinString = string.Empty;
            }
            else
            {
                return false;
            }

            if (ticks < DateTime.MinValue.Ticks || ticks > DateTime.MaxValue.Ticks)
            {
                return false;
            }

            if (lobbyId == 0UL && string.IsNullOrEmpty(joinString))
            {
                return false;
            }

            DateTime savedUtc = new DateTime(ticks, DateTimeKind.Utc);
            DateTime nowUtc = utcNow.Kind == DateTimeKind.Utc ? utcNow : utcNow.ToUniversalTime();
            TimeSpan age = nowUtc - savedUtc;

            if (age > maxAge)
            {
                return false;
            }

            // Reject timestamps unreasonably far in the future (> 5 minutes clock skew)
            if (age < TimeSpan.FromMinutes(-5))
            {
                return false;
            }

            record.LobbyId = lobbyId;
            record.JoinString = joinString;
            record.UtcTimestamp = savedUtc;
            return true;
        }

        private static List<ulong> NormalizeIds(IEnumerable<ulong> workshopIds)
        {
            List<ulong> list = new List<ulong>();
            if (workshopIds == null)
            {
                return list;
            }

            HashSet<ulong> seen = new HashSet<ulong>();
            foreach (ulong id in workshopIds)
            {
                if (id != 0UL && seen.Add(id))
                {
                    list.Add(id);
                }
            }

            list.Sort();
            return list;
        }

        private static string SanitizePaste(string raw)
        {
            StringBuilder sb = new StringBuilder(raw.Length);
            for (int i = 0; i < raw.Length; i++)
            {
                char c = raw[i];
                if (c == '\r' || c == '\n' || c == '\t' || c == ' ')
                {
                    continue;
                }
                sb.Append(c);
            }

            string s = sb.ToString();
            bool stripped = true;
            while (stripped && s.Length >= 2)
            {
                stripped = false;
                char first = s[0];
                char last = s[s.Length - 1];
                if ((first == '`' && last == '`') ||
                    (first == '"' && last == '"') ||
                    (first == '\'' && last == '\''))
                {
                    s = s.Substring(1, s.Length - 2);
                    stripped = true;
                }
            }

            return s;
        }

        private static string ToBase36(ulong value)
        {
            if (value == 0UL)
            {
                return "0";
            }

            char[] buffer = new char[14];
            int pos = buffer.Length;
            ulong remaining = value;
            while (remaining > 0UL)
            {
                ulong digit = remaining % BASE36;
                remaining /= BASE36;
                pos--;
                buffer[pos] = BASE36_ALPHABET[(int)digit];
            }

            return new string(buffer, pos, buffer.Length - pos);
        }

        private static bool TryFromBase36(string token, out ulong value)
        {
            value = 0UL;
            if (string.IsNullOrEmpty(token))
            {
                return false;
            }

            ulong acc = 0UL;
            for (int i = 0; i < token.Length; i++)
            {
                char c = token[i];
                int digit;
                if (c >= '0' && c <= '9')
                {
                    digit = c - '0';
                }
                else if (c >= 'a' && c <= 'z')
                {
                    digit = 10 + (c - 'a');
                }
                else if (c >= 'A' && c <= 'Z')
                {
                    digit = 10 + (c - 'A');
                }
                else
                {
                    return false;
                }

                ulong d = (ulong)digit;
                if (acc > (ulong.MaxValue - d) / BASE36)
                {
                    return false;
                }

                acc = acc * BASE36 + d;
            }

            value = acc;
            return true;
        }
    }
}
