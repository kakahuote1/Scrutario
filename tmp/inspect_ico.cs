using System;
using System.IO;
class P{static void Main(){var b=File.ReadAllBytes(@"D:\[download]\image.ico"); int count=BitConverter.ToUInt16(b,4); Console.WriteLine("count="+count); for(int i=0;i<count;i++){int o=6+i*16; int w=b[o]; if(w==0)w=256; int h=b[o+1]; if(h==0)h=256; int bit=BitConverter.ToUInt16(b,o+6); int bytes=BitConverter.ToInt32(b,o+8); int off=BitConverter.ToInt32(b,o+12); Console.WriteLine(string.Format("{0}: {1}x{2} bit={3} bytes={4} offset={5} sig={6:X2}{7:X2}{8:X2}{9:X2}",i,w,h,bit,bytes,off,b[off],b[off+1],b[off+2],b[off+3])); }} }
