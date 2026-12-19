namespace UnityBundleUnpacker.Core.Discovery;

/// <summary>
/// Seekable read-only Stream slice starting at a fixed byte offset (e.g. stripping obfuscation headers with zero copy).
/// </summary>
public sealed class OffsetSubStream : Stream
{
    private readonly Stream _inner;
    private readonly long _baseOffset;
    private readonly long _length;
    private readonly bool _leaveOpen;
    private long _position;

    public OffsetSubStream(Stream inner, long baseOffset, long? length = null, bool leaveOpen = false)
    {
        if (!inner.CanSeek) throw new ArgumentException("Inner stream must be seekable.", nameof(inner));
        if (baseOffset < 0 || baseOffset > inner.Length) throw new ArgumentOutOfRangeException(nameof(baseOffset));

        _inner = inner;
        _baseOffset = baseOffset;
        _length = length ?? (inner.Length - baseOffset);
        _leaveOpen = leaveOpen;
        _position = 0;
        _inner.Position = _baseOffset;
    }

    public override bool CanRead => _inner.CanRead;
    public override bool CanSeek => true;
    public override bool CanWrite => false;
    public override long Length => _length;

    public override long Position
    {
        get => _position;
        set
        {
            if (value < 0 || value > _length) throw new ArgumentOutOfRangeException(nameof(value));
            _position = value;
            _inner.Position = _baseOffset + _position;
        }
    }

    public override int Read(byte[] buffer, int offset, int count)
    {
        long remaining = _length - _position;
        if (remaining <= 0) return 0;
        int toRead = (int)Math.Min(count, remaining);
        _inner.Position = _baseOffset + _position;
        int read = _inner.Read(buffer, offset, toRead);
        _position += read;
        return read;
    }

    public override int Read(Span<byte> buffer)
    {
        long remaining = _length - _position;
        if (remaining <= 0) return 0;
        int toRead = (int)Math.Min(buffer.Length, remaining);
        _inner.Position = _baseOffset + _position;
        int read = _inner.Read(buffer[..toRead]);
        _position += read;
        return read;
    }

    public override long Seek(long offset, SeekOrigin origin)
    {
        long next = origin switch
        {
            SeekOrigin.Begin => offset,
            SeekOrigin.Current => _position + offset,
            SeekOrigin.End => _length + offset,
            _ => throw new ArgumentOutOfRangeException(nameof(origin))
        };
        if (next < 0) next = 0;
        if (next > _length) next = _length;
        Position = next;
        return _position;
    }

    public override void Flush() { }
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

    protected override void Dispose(bool disposing)
    {
        if (disposing && !_leaveOpen)
        {
            _inner.Dispose();
        }
        base.Dispose(disposing);
    }
}
